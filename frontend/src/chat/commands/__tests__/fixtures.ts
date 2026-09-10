// Shared stubs for the command suites: a documents domain whose createDocument
// answers through onCreated, two types, and a context factory.
import { vi } from 'vitest';
import type { ChatCommandContext, ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import type { CreateDocumentMeta, DocumentInfo } from '../../../hooks/useDocuments';
import type { DocumentType } from '../../../types/documentType';
import type { AppChatCommandDeps } from '../deps';

export const DOCS: DocumentInfo[] = [
  { id: 'd-old', title: 'Retro notes', type: 'custom', status: 'active', createdBy: 'u-bob', createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-02T00:00:00Z', icon: '📝' },
  { id: 'd-road', title: 'Roadmap', type: 'Spec', status: 'active', createdBy: 'u-ada', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-08T00:00:00Z', icon: '🗺️' },
  { id: 'd-plan', title: 'Roadmap review plan', type: 'custom', status: 'active', createdBy: 'u-ada', createdAt: '2026-09-05T00:00:00Z', updatedAt: '2026-09-07T00:00:00Z', icon: '📄' },
];

export const TYPES: DocumentType[] = [
  { id: 't-spec', name: 'Spec', description: 'A technical spec', icon: '📐', fields: [], createdAt: 'x', updatedAt: 'x' },
  { id: 't-adr', name: 'Decision record', description: 'Why we chose it', icon: '⚖️', fields: [], createdAt: 'x', updatedAt: 'x' },
];

export interface Stubs {
  deps: AppChatCommandDeps;
  created: CreateDocumentMeta[];
  createDocument: ReturnType<typeof vi.fn>;
  startCall: ReturnType<typeof vi.fn>;
  shareDocument: ReturnType<typeof vi.fn>;
}

/** Deps whose createDocument reports the new document back immediately as `new-<n>`. */
export function makeDeps(overrides: Partial<AppChatCommandDeps> = {}, opts: { createResponds?: boolean } = {}): Stubs {
  const created: CreateDocumentMeta[] = [];
  let n = 0;
  const createDocument = vi.fn((meta: CreateDocumentMeta) => {
    created.push(meta);
    if (opts.createResponds === false) return;
    n += 1;
    meta.onCreated?.({
      id: `new-${n}`, title: meta.title, type: meta.type, status: 'active', createdBy: 'u-ada', createdAt: 'now', updatedAt: 'now', icon: meta.icon ?? '📄',
      ...(meta.description ? { description: meta.description } : {}), ...(meta.channel ? { channel: meta.channel } : {}),
    });
  });
  const startCall = vi.fn();
  const shareDocument = vi.fn();
  const deps: AppChatCommandDeps = {
    apiBaseUrl: 'http://api.test',
    docsDomain: { documents: DOCS, createDocument },
    loadTypes: () => TYPES,
    startCall,
    canCall: () => true,
    shareDocument,
    conversationName: () => '#design',
    createTimeoutMs: 50,
    ...overrides,
  };
  return { deps, created, createDocument, startCall, shareDocument };
}

export interface CtxStubs {
  ctx: ChatCommandContext;
  opened: ChatSidePanelRef[];
  toasts: string[];
  navigated: string[];
}

export function makeCtx(text: string, overrides: Partial<ChatCommandContext> = {}): CtxStubs {
  const opened: ChatSidePanelRef[] = [];
  const toasts: string[] = [];
  const navigated: string[] = [];
  const trigger = text.split(/\s+/)[0] ?? '';
  const ctx: ChatCommandContext = {
    channel: 'room:design',
    channelKind: 'room',
    user: { id: 'u-ada', displayName: 'Ada' },
    idToken: 'tok',
    text,
    argumentText: text.slice(trigger.length).trim(),
    sidePanel: { current: null, open: (p) => { opened.push(p); }, close: () => {} },
    toast: (m) => { toasts.push(m); },
    navigate: (p) => { navigated.push(p); },
    ...overrides,
  };
  return { ctx, opened, toasts, navigated };
}

/** A 202 from `/api/chat/commands/:trigger/run`, with the server's card shape. */
export function stubDispatch(overrides: Record<string, unknown> = {}) {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const trigger = /\/api\/chat\/commands\/([^/]+)\/run/.exec(url)?.[1] ?? 'unknown';
    return new Response(JSON.stringify({
      runId: 'r-1',
      pipelineId: `${trigger}-pipeline`,
      card: {
        kind: 'agent-run',
        command: `/${trigger}`,
        instruction: body.text,
        runId: 'r-1',
        pipelineId: `${trigger}-pipeline`,
        ...(body.documentId ? { documentId: body.documentId } : {}),
        agent: { userId: 'agent:haiku', displayName: 'Haiku' },
        ...overrides,
      },
    }), { status: 202, headers: { 'Content-Type': 'application/json' } });
  });
  return {
    fetchMock,
    /** The one request's URL and parsed body. */
    request(i = 0): { url: string; body: Record<string, unknown>; headers: Record<string, string> } {
      const [url, init] = fetchMock.mock.calls[i] as [string, RequestInit];
      return { url, body: JSON.parse(String(init.body)) as Record<string, unknown>, headers: init.headers as Record<string, string> };
    },
  };
}
