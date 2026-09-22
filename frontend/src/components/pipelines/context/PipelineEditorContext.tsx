// frontend/src/components/pipelines/context/PipelineEditorContext.tsx
//
// Per-pipeline editor state: definition, dirty flag, selection, and the
// edit operations invoked by the canvas (add / update / remove nodes and
// edges, drag-to-reposition, duplicate). Persistence is debounced to
// localStorage via `pipelineStorage`. See PIPELINES_PLAN.md §13.1 / §13.4.
//
// History: a bounded undo stack stores prior `{nodes, edges}` snapshots;
// mutations push onto undo and clear redo. Undo pops from undo onto redo.
// Only nodes/edges are tracked — metadata (name, description) changes are
// intentionally out of scope for undo.

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  NodeData,
  NodeType,
  PipelineDefinition,
  PipelineEdge,
  PipelineNode,
} from '../../../types/pipeline';
import {
  AGENT_DEFAULT_MAX_TURNS,
  AGENT_DEFAULT_TIMEOUT_MS,
} from '../../../types/pipeline';
import {
  savePipelinePositionsOnly,
} from '../persistence/pipelineStorage';
import {
  loadPipeline,
  publishPipeline as publishPipelineStorage,
  savePipeline,
  VersionConflictError,
} from '../persistence/pipelineStorageRemote';
import { recordRecentType } from '@connorhoehn/ui-components/pipelines';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SAVE_DEBOUNCE_MS = 500;
const HISTORY_LIMIT = 50;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What happened when a publish was attempted. */
export type PublishOutcome =
  | { ok: true }
  | { ok: false; reason: string };

/** Why an autosave did not land. */
export interface SaveError {
  kind: 'conflict' | 'failed';
  message: string;
}

interface HistoryFrame {
  nodes: PipelineNode[];
  edges: PipelineEdge[];
}

export interface PipelineEditorValue {
  definition: PipelineDefinition | null;
  dirty: boolean;
  /** Why the last autosave did not land, or null. Never silently null on failure. */
  saveError: SaveError | null;
  selectedNodeId: string | null;
  setSelectedNodeId: (id: string | null) => void;
  addNode: (type: NodeType, position: { x: number; y: number }) => string;
  updateNode: (id: string, patch: Partial<PipelineNode>) => void;
  updateNodeData: (id: string, patch: Partial<NodeData>) => void;
  removeNode: (id: string) => void;
  duplicateNodes: (ids: string[]) => string[];
  addEdge: (edge: Omit<PipelineEdge, 'id'>) => string;
  removeEdge: (id: string) => void;
  setPositions: (
    updates: Array<{ id: string; position: { x: number; y: number } }>,
  ) => void;
  save: () => void;
  /**
   * Publish the current draft.
   *
   * Resolves with the outcome rather than returning void: the caller used to
   * fire a "Pipeline published" toast the instant this was CALLED, so a refused
   * publish — a validation gate, a version conflict, a dead server — still told
   * the operator their pipeline was live. Publishing is what makes a pipeline
   * runnable; being wrong about it is worse than being silent about it.
   */
  publish: () => Promise<PublishOutcome>;
  revert: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /**
   * Rename the pipeline. Metadata-only mutation — not tracked by undo/redo
   * (consistent with the top-level contract that history covers nodes/edges).
   */
  rename: (name: string) => void;
  /** Set the pipeline icon (emoji). Metadata-only, not tracked by undo/redo. */
  setIcon: (icon: string) => void;
  /** Replace the pipeline's tag list. Metadata-only, not tracked by undo/redo. */
  setTags: (tags: string[]) => void;
}

// ---------------------------------------------------------------------------
// Default NodeData factories — keep the discriminated union valid on insert
// ---------------------------------------------------------------------------

/**
 * Every node type THIS host can instantiate AND execute. Single source of
 * truth for two consumers:
 *
 *   1. `addNode` refuses types outside this set. The ui-components palette
 *      ships a superset of node types (knowledge-base, graph-query, memory,
 *      guardrail, policy, …) that this host has no `defaultNodeData` factory
 *      or executor for — inserting one used to create a node with
 *      `data: undefined` and crash the entire editor inside validation.
 *   2. `PipelineEditorServicesProvider`'s `executableNodeTypes` — the palette
 *      marks everything outside this set with a "preview" badge so authors
 *      see up front that the type has no executor in this deployment.
 *
 * Promoting a preview type (see how `agent` was wired): add it here, give it
 * a `defaultNodeData` case below, and a config panel in ConfigPanel.tsx.
 */
export const EXECUTABLE_NODE_TYPES: readonly NodeType[] = [
  'trigger',
  'llm',
  'agent',
  'transform',
  'condition',
  'action',
  'mcp-tool',
  'fork',
  'join',
  'approval',
  'scatter',
  'image-source',
  'image:vision-analyze',
  'image:crop',
  'image:adjust-bw',
  'image:adjust-layer',
  'image:save',
  'image:resize',
  'image:transform',
  'image:format-convert',
  'image:sharpen',
  'image:watermark',
  'image:generate',
  'image:variation',
  'image:edit-prompt',
  'image:upscale',
  'image:dimensions',
  'image:vision-classify',
  'image:vision-describe',
  'image:vision-tag',
  'image:vision-extract-text',
  // Agent-loop step kinds. Promoted out of the generic server-step path
  // (which is what the comment above means by "promoting a preview type"):
  // each has a config panel in ConfigPanel.tsx, a node face in nodes/index.ts
  // and a `defaultNodeData` case below.
  'deck',
  'meeting:create',
  'agenda:write',
];

const INSTANTIABLE_TYPES = new Set<string>(EXECUTABLE_NODE_TYPES);

/**
 * Step kinds platform-api registered, learned at runtime from
 * `GET /api/pipelines/step-kinds`.
 *
 * The list above is compile-time: the library types this deployment wired a
 * config panel and a data factory for. It can never include the ~50 kinds a
 * server registers at bootstrap (`document:apply`, `transcript:store`), which
 * is why every one of them rendered "Preview — no executor" — the opposite of
 * true — and why dragging one inserted nothing. They do not need a bespoke
 * factory: a server step is its kind plus a label, an optional flag and a retry
 * policy, which is exactly what ServerStepConfig edits.
 *
 * Module-level rather than context because `isInstantiableNodeType` is called
 * from the drag/drop path as a plain function, outside React.
 */
let knownServerKinds: ReadonlySet<string> = new Set();

/** Tell the editor which server kinds this deployment can run. */
export function setKnownServerKinds(kinds: readonly string[]): void {
  knownServerKinds = new Set(kinds.filter((k) => k.includes(':')));
}

/** True for a kind the server registered (as opposed to a library node type). */
export function isServerStepKind(type: string): boolean {
  return !INSTANTIABLE_TYPES.has(type) && knownServerKinds.has(type);
}

/** Runtime guard: the palette hands us raw strings (drag payloads), not the
 * compile-time `NodeType` union — reject anything without a data factory. */
export function isInstantiableNodeType(type: string): type is NodeType {
  return INSTANTIABLE_TYPES.has(type) || knownServerKinds.has(type);
}

function defaultNodeData(type: NodeType): NodeData {
  // A server-registered kind carries its kind as `type` and nothing else that
  // the editor owns — the executor fixes its inputs and outputs.
  if (isServerStepKind(type)) {
    return { type, label: '', optional: false } as unknown as NodeData;
  }
  switch (type) {
    case 'trigger':
      return { type: 'trigger', triggerType: 'manual' };
    case 'llm':
      return {
        type: 'llm',
        provider: 'bedrock',
        model: 'claude-sonnet-4-6',
        systemPrompt: 'You are a helpful assistant.',
        userPromptTemplate: '{{context.input}}',
        temperature: 0.7,
        maxTokens: 4096,
        streaming: true,
      };
    case 'agent':
      // DEFAULT-DENY: `allowedTools` is deliberately an empty array, not a
      // starter allowlist. A freshly-dropped agent node runs with no tools
      // (i.e. degenerates to a plain completion) until the author opts in
      // per tool — see the agent-step contract, non-negotiable #1.
      return {
        type: 'agent',
        prompt: '',
        systemPrompt: '',
        model: 'sonnet',
        allowedTools: [],
        maxTurns: AGENT_DEFAULT_MAX_TURNS,
        timeoutMs: AGENT_DEFAULT_TIMEOUT_MS,
      };
    // Agent-loop step kinds. Each resolves its real input from context at run
    // time, so a freshly-dropped node is deliberately near-empty: writing a
    // specimen `specFrom` here would be an invented path that resolves to
    // nothing, which is exactly the failure the agent node's variable pills
    // were fixed to stop producing.
    case 'deck':
      return { type: 'deck' };
    case 'meeting:create':
      return { type: 'meeting:create' };
    case 'agenda:write':
      return { type: 'agenda:write' };
    case 'transform':
      return { type: 'transform', transformType: 'jsonpath', expression: '' };
    case 'condition':
      return { type: 'condition', expression: '' };
    case 'action':
      return { type: 'action', actionType: 'notify', config: {} };
    case 'mcp-tool':
      // Palette shortcut for an Action node pre-configured with the
      // `mcp-tool` actionType — same runtime path as Action, just one click
      // less to wire up.
      return { type: 'action', actionType: 'mcp-tool', config: {} };
    case 'fork':
      return { type: 'fork', branchCount: 2 };
    case 'join':
      return { type: 'join', mode: 'all', mergeStrategy: 'deep-merge' };
    case 'approval':
      return {
        type: 'approval',
        approvers: [],
        requiredCount: 1,
      };
    case 'image:vision-analyze':
      return {
        type: 'image:vision-analyze',
        userPrompt: 'Describe what you see in the image.',
        // Default to the {{context.trigger.…}} convention used by the
        // LLM node docs. The editor's Run modal wraps the trigger
        // inputs under `trigger` so this path resolves at runtime.
        imageRefPath: '$.trigger.imageRef',
        model: 'claude-sonnet-4-6',
        maxOutputTokens: 2048,
      };
    case 'scatter':
      return {
        type: 'scatter',
        // The executor flat-merges every step's output keys to top-level
        // context. A vision extract step's `extracted` becomes available
        // at `$.extracted.regions` after it runs — no node-id substitution
        // needed and no spurious `.output.` wrapper.
        itemsPath: '$.extracted.regions',
        itemAlias: 'item',
        maxConcurrency: 4,
      };
    case 'image:crop':
      return {
        type: 'image:crop',
        // Server-side defaults; leave undefined so the step handler
        // can resolve them from the scatter context automatically.
        sourceImagePath: undefined,
        bboxPath: undefined,
        materialize: true,
      };
    case 'image:adjust-bw':
      return {
        type: 'image:adjust-bw',
        algorithm: 'luminosity',
        contrast: 1,
      };
    case 'image:adjust-layer':
      return {
        type: 'image:adjust-layer',
        layers: [],
      };
    case 'image:save':
      return {
        type: 'image:save',
        filenameTemplate: 'crop-{{scatter.index}}.png',
      };
    // Sharp transforms
    case 'image:resize':
      return {
        type: 'image:resize',
        // The handler errors out when both width and height are omitted;
        // ship a sensible default so a freshly-dragged Resize node works
        // on first run without forcing the user to fill in dimensions.
        width: 512,
        fit: 'cover',
        withoutEnlargement: false,
      };
    case 'image:transform':
      return {
        type: 'image:transform',
        operations: [{ op: 'rotate', degrees: 90 }],
      };
    case 'image:format-convert':
      return {
        type: 'image:format-convert',
        format: 'jpeg',
        quality: 80,
        stripMetadata: false,
      };
    case 'image:sharpen':
      return {
        type: 'image:sharpen',
        sigma: 1,
      };
    case 'image:watermark':
      return {
        type: 'image:watermark',
        overlayImageId: '',
        gravity: 'southeast',
        opacity: 1,
      };
    // Generative AI
    case 'image:generate':
      return {
        type: 'image:generate',
        prompt: '',
        model: 'amazon.titan-image-generator-v2:0',
        width: 512,
        height: 512,
        numImages: 1,
      };
    case 'image:variation':
      return {
        type: 'image:variation',
        model: 'amazon.nova-canvas-v1:0',
        numVariations: 1,
        similarity: 0.7,
      };
    case 'image:edit-prompt':
      return {
        type: 'image:edit-prompt',
        prompt: '',
        model: 'amazon.nova-canvas-v1:0',
      };
    case 'image:upscale':
      return {
        type: 'image:upscale',
        maxEdge: 1024,
      };
    // Dimensions inspection (data out)
    case 'image:dimensions':
      return {
        type: 'image:dimensions',
        maxEdge: 1024,
      };
    // Chained vision
    case 'image:vision-classify':
      return {
        type: 'image:vision-classify',
        // Full Anthropic model id with version suffix — `claude-haiku-4-5`
        // alone returns model_not_found from the API.
        model: 'claude-haiku-4-5-20251001',
        imageRefPath: '$.trigger.imageRef',
        // Validation requires labels.length >= 2 — ship two sensible
        // defaults so a freshly-dragged classify node passes validation
        // without forcing the user to add labels before any save works.
        labels: ['object', 'other'],
        maxOutputTokens: 256,
      };
    case 'image:vision-describe':
      return {
        type: 'image:vision-describe',
        model: 'claude-haiku-4-5-20251001',
        imageRefPath: '$.trigger.imageRef',
        userPrompt: 'Describe what you see in this image.',
        maxOutputTokens: 512,
      };
    case 'image:vision-tag':
      return {
        type: 'image:vision-tag',
        model: 'claude-haiku-4-5-20251001',
        imageRefPath: '$.trigger.imageRef',
        maxTags: 10,
        maxOutputTokens: 256,
      };
    case 'image:vision-extract-text':
      return {
        type: 'image:vision-extract-text',
        model: 'claude-sonnet-4-6',
        imageRefPath: '$.trigger.imageRef',
        maxOutputTokens: 1024,
      };
    case 'image-source':
      return {
        type: 'image-source',
        imageId: undefined,
        outputKey: 'imageRef',
      };
  }
}

function genId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

export const PipelineEditorContext =
  createContext<PipelineEditorValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface PipelineEditorProviderProps {
  pipelineId: string;
  children: React.ReactNode;
}

export function PipelineEditorProvider({
  pipelineId,
  children,
}: PipelineEditorProviderProps) {
  const [definition, setDefinition] = useState<PipelineDefinition | null>(null);
  const [dirty, setDirty] = useState(false);
  /**
   * Why the last autosave did not land, or null when it did.
   *
   * Both failure paths below used to be silent. A version conflict RELOADED the
   * server's copy over the user's edit — so the change simply vanished, the
   * control snapped back, and nothing said why. Any other failure left the
   * definition dirty to retry, which looks identical to a save in progress.
   * A save that did not happen has to say so.
   */
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<HistoryFrame[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryFrame[]>([]);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load on mount / pipelineId change.
  useEffect(() => {
    let cancelled = false;
    setDefinition(null);
    setDirty(false);
    setSelectedNodeId(null);
    setUndoStack([]);
    setRedoStack([]);
    loadPipeline(pipelineId).then((loaded) => {
      if (cancelled) return;
      if (loaded) {
        loaded.nodes = loaded.nodes ?? [];
        loaded.edges = loaded.edges ?? [];
      }
      setDefinition(loaded);
    });
    return () => { cancelled = true; };
  }, [pipelineId]);

  // Debounced autosave. Cancels any pending timer on unmount / new edit.
  useEffect(() => {
    if (!dirty || !definition) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void savePipeline(definition)
        .then((saved) => {
          setSaveError(null);
          // Apply the server-returned authoritative version. Same-id guard
          // avoids overwriting a pipeline the user navigated to mid-save.
          setDefinition((prev) =>
            prev && prev.id === saved.id && !saved.publishedSnapshot
              ? { ...prev, version: saved.version, updatedAt: saved.updatedAt }
              : prev,
          );
          setDirty(false);
        })
        .catch((err) => {
          // Optimistic-lock conflict: another writer saved since we loaded.
          // Reload the authoritative def rather than clobbering them.
          if (err instanceof VersionConflictError) {
            void loadPipeline(pipelineId).then((latest) => {
              if (latest) setDefinition(latest);
              setDirty(false);
              // Reloading is right — the other writer's work should not be
              // clobbered — but it throws away what this person just did, and
              // that must not happen quietly.
              setSaveError({
                kind: 'conflict',
                message: 'Someone else saved first. Your last change was dropped and the pipeline reloaded.',
              });
            });
            return;
          }
          // Other errors: leave dirty so the next edit retries — but say that
          // it has not saved, rather than sitting on "Saving…" indefinitely.
          setSaveError({
            kind: 'failed',
            message: err instanceof Error ? err.message : 'The pipeline could not be saved.',
          });
        });
    }, SAVE_DEBOUNCE_MS);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [definition, dirty]);

  // -------------------------------------------------------------------------
  // History helpers
  // -------------------------------------------------------------------------

  const pushHistory = useCallback((prev: PipelineDefinition) => {
    setUndoStack((stack) => {
      const next = [
        ...stack,
        { nodes: prev.nodes, edges: prev.edges },
      ];
      if (next.length > HISTORY_LIMIT) next.shift();
      return next;
    });
    setRedoStack([]);
  }, []);

  // Commit a mutation atomically: push current state onto undo, apply
  // `mutator`, mark dirty. Returns the (possibly updated) definition so
  // callers can read back generated IDs.
  const commit = useCallback(
    (
      mutator: (def: PipelineDefinition) => PipelineDefinition,
    ): PipelineDefinition | null => {
      let committed: PipelineDefinition | null = null;
      setDefinition((prev) => {
        if (!prev) return prev;
        pushHistory(prev);
        const next = mutator(prev);
        committed = next;
        return next;
      });
      setDirty(true);
      return committed;
    },
    [pushHistory],
  );

  // -------------------------------------------------------------------------
  // Mutations
  // -------------------------------------------------------------------------

  const addNode = useCallback(
    (type: NodeType, position: { x: number; y: number }): string => {
      // The drag/drop path delivers arbitrary strings from the palette's
      // superset of node types. Types without a defaultNodeData factory MUST
      // NOT be inserted — a node with undefined data crashed the editor.
      if (!isInstantiableNodeType(type)) {
        console.warn(
          `[pipeline-editor] refused to insert node type '${type}' — no executor in this deployment (palette marks it as preview)`,
        );
        return '';
      }
      const id = genId();
      commit((def) => ({
        ...def,
        nodes: [
          ...def.nodes,
          { id, type, position, data: defaultNodeData(type) },
        ],
      }));
      // Populate the palette's "Recently used" ring buffer so the next
      // session surfaces this node type at the top of the rail. The SDK
      // persists to localStorage and broadcasts via the `storage` event
      // so multi-tab usage stays consistent.
      // Same library-union boundary as PaletteRail: the SDK's recent-types ring
      // is typed against the library's own NodeType, which has no agent-loop
      // kinds. It stores the string either way.
      recordRecentType(type as Parameters<typeof recordRecentType>[0]);
      return id;
    },
    [commit],
  );

  const updateNode = useCallback(
    (id: string, patch: Partial<PipelineNode>): void => {
      commit((def) => ({
        ...def,
        nodes: def.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
      }));
    },
    [commit],
  );

  const updateNodeData = useCallback(
    (id: string, patch: Partial<NodeData>): void => {
      commit((def) => ({
        ...def,
        nodes: def.nodes.map((n) => {
          if (n.id !== id) return n;
          // Preserve the discriminator — `patch` is expected to be a valid
          // partial of the existing node's NodeData variant.
          const mergedData = { ...n.data, ...patch } as NodeData;
          return { ...n, data: mergedData };
        }),
      }));
    },
    [commit],
  );

  const removeNode = useCallback(
    (id: string): void => {
      commit((def) => ({
        ...def,
        nodes: def.nodes.filter((n) => n.id !== id),
        edges: def.edges.filter((e) => e.source !== id && e.target !== id),
      }));
      setSelectedNodeId((cur) => (cur === id ? null : cur));
    },
    [commit],
  );

  const duplicateNodes = useCallback(
    (ids: string[]): string[] => {
      const newIds: string[] = [];
      commit((def) => {
        const idSet = new Set(ids);
        const idMap = new Map<string, string>();
        const clones: PipelineNode[] = def.nodes
          .filter((n) => idSet.has(n.id))
          .map((n) => {
            const fresh = genId();
            idMap.set(n.id, fresh);
            newIds.push(fresh);
            return {
              ...n,
              id: fresh,
              position: { x: n.position.x + 40, y: n.position.y + 40 },
              data: { ...n.data },
            };
          });
        // Clone edges that are internal to the selection.
        const clonedEdges: PipelineEdge[] = def.edges
          .filter((e) => idSet.has(e.source) && idSet.has(e.target))
          .map((e) => ({
            ...e,
            id: genId(),
            source: idMap.get(e.source) ?? e.source,
            target: idMap.get(e.target) ?? e.target,
          }));
        return {
          ...def,
          nodes: [...def.nodes, ...clones],
          edges: [...def.edges, ...clonedEdges],
        };
      });
      return newIds;
    },
    [commit],
  );

  const addEdge = useCallback(
    (edge: Omit<PipelineEdge, 'id'>): string => {
      const id = genId();
      commit((def) => ({
        ...def,
        edges: [...def.edges, { id, ...edge }],
      }));
      return id;
    },
    [commit],
  );

  const removeEdge = useCallback(
    (id: string): void => {
      commit((def) => ({
        ...def,
        edges: def.edges.filter((e) => e.id !== id),
      }));
    },
    [commit],
  );

  const setPositions = useCallback(
    (
      updates: Array<{ id: string; position: { x: number; y: number } }>,
    ): void => {
      if (updates.length === 0) return;
      setDefinition((prev) => {
        if (!prev) return prev;
        const byId = new Map(updates.map((u) => [u.id, u.position]));
        const next = {
          ...prev,
          nodes: prev.nodes.map((n) => {
            const pos = byId.get(n.id);
            return pos ? { ...n, position: pos } : n;
          }),
        };
        savePipelinePositionsOnly(next);
        return next;
      });
    },
    [],
  );

  // -------------------------------------------------------------------------
  // Persistence actions
  // -------------------------------------------------------------------------

  const save = useCallback((): void => {
    if (!definition) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    void savePipeline(definition)
      .then((saved) => {
        setDefinition((prev) =>
          prev && prev.id === saved.id && !saved.publishedSnapshot
            ? { ...prev, version: saved.version, updatedAt: saved.updatedAt }
            : prev,
        );
        setDirty(false);
      })
      .catch((err) => {
        if (err instanceof VersionConflictError) {
          void loadPipeline(pipelineId).then((latest) => {
            if (latest) setDefinition(latest);
            setDirty(false);
          });
        }
      });
  }, [definition, pipelineId]);

  const publish = useCallback(async (): Promise<PublishOutcome> => {
    if (!definition) return { ok: false, reason: 'No pipeline loaded.' };
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const defId = definition.id;
    const doPublish = async (): Promise<PublishOutcome> => {
      if (dirty) {
        try {
          // Flush the current draft before publishing.
          await savePipeline(definition);
          setDirty(false);
        } catch (err) {
          if (err instanceof VersionConflictError) {
            // Don't publish a stale draft over another writer's save —
            // reload the latest and let the operator re-publish.
            const latest = await loadPipeline(pipelineId);
            if (latest) setDefinition(latest);
            setDirty(false);
            return {
              ok: false,
              reason: 'Someone else saved while you were publishing. The pipeline reloaded — check it, then publish again.',
            };
          }
          throw err;
        }
      }
      const published = await publishPipelineStorage(defId);
      if (published) setDefinition(published);
      return { ok: true };
    };
    try {
      return await doPublish();
    } catch (err) {
      // The Publish button is validation-gated and the storage layer enforces
      // the same gate (PublishBlockedError), but a refusal still has to reach
      // the operator rather than only the console.
      console.warn('[pipeline-editor] publish failed:', err);
      return {
        ok: false,
        reason: err instanceof Error ? err.message : 'The pipeline could not be published.',
      };
    }
  }, [definition, dirty, pipelineId]);

  const revert = useCallback((): void => {
    void loadPipeline(pipelineId).then((loaded) => {
      setDefinition(loaded);
      setDirty(false);
      setUndoStack([]);
      setRedoStack([]);
    });
  }, [pipelineId]);

  // -------------------------------------------------------------------------
  // Metadata mutations (not tracked by undo — per the history contract above,
  // only node/edge changes go on the undo stack).
  // -------------------------------------------------------------------------

  const rename = useCallback((name: string): void => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setDefinition((prev) => {
      if (!prev || prev.name === trimmed) return prev;
      return { ...prev, name: trimmed };
    });
    setDirty(true);
  }, []);

  const setIcon = useCallback((icon: string): void => {
    setDefinition((prev) => {
      if (!prev || prev.icon === icon) return prev;
      return { ...prev, icon };
    });
    setDirty(true);
  }, []);

  const setTags = useCallback((tags: string[]): void => {
    setDefinition((prev) => {
      if (!prev) return prev;
      const a = prev.tags ?? [];
      if (a.length === tags.length && a.every((t, i) => t === tags[i])) return prev;
      return { ...prev, tags: [...tags] };
    });
    setDirty(true);
  }, []);

  // -------------------------------------------------------------------------
  // Undo / redo
  // -------------------------------------------------------------------------

  const undo = useCallback((): void => {
    setUndoStack((stack) => {
      if (stack.length === 0 || !definition) return stack;
      const frame = stack[stack.length - 1];
      setRedoStack((redo) => [
        ...redo,
        { nodes: definition.nodes, edges: definition.edges },
      ]);
      setDefinition({ ...definition, nodes: frame.nodes, edges: frame.edges });
      setDirty(true);
      return stack.slice(0, -1);
    });
  }, [definition]);

  const redo = useCallback((): void => {
    setRedoStack((stack) => {
      if (stack.length === 0 || !definition) return stack;
      const frame = stack[stack.length - 1];
      setUndoStack((undoS) => {
        const next = [
          ...undoS,
          { nodes: definition.nodes, edges: definition.edges },
        ];
        if (next.length > HISTORY_LIMIT) next.shift();
        return next;
      });
      setDefinition({ ...definition, nodes: frame.nodes, edges: frame.edges });
      setDirty(true);
      return stack.slice(0, -1);
    });
  }, [definition]);

  const value = useMemo<PipelineEditorValue>(
    () => ({
      definition,
      dirty,
      saveError,
      selectedNodeId,
      setSelectedNodeId,
      addNode,
      updateNode,
      updateNodeData,
      removeNode,
      duplicateNodes,
      addEdge,
      removeEdge,
      setPositions,
      save,
      publish,
      revert,
      undo,
      redo,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      rename,
      setIcon,
      setTags,
    }),
    [
      definition,
      dirty,
      saveError,
      selectedNodeId,
      addNode,
      updateNode,
      updateNodeData,
      removeNode,
      duplicateNodes,
      addEdge,
      removeEdge,
      setPositions,
      save,
      publish,
      revert,
      undo,
      redo,
      undoStack.length,
      redoStack.length,
      rename,
      setIcon,
      setTags,
    ],
  );

  return (
    <PipelineEditorContext.Provider value={value}>
      {children}
    </PipelineEditorContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function usePipelineEditor(): PipelineEditorValue {
  const ctx = useContext(PipelineEditorContext);
  if (!ctx) {
    throw new Error(
      'usePipelineEditor must be used within a PipelineEditorProvider',
    );
  }
  return ctx;
}
