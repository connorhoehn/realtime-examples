// frontend/src/components/pipelines/canvas/PipelineOverview.tsx
//
// What the right rail shows when no node is selected.
//
// That rail used to hold the words "Select a node to configure" and nothing
// else — roughly a fifth of the editor given over to an instruction, on the
// screen you land on. It is also the state you are in for the whole of the
// first read of a pipeline, which is the state that matters most here: these
// definitions are increasingly written by agents, and the person opening one
// is trying to answer "what is this and is it sound?", not "let me configure
// step four".
//
// So the idle rail answers that instead: how the pipeline starts, the steps in
// execution order, and anything validation is unhappy about — every row a way
// into the node it names. It doubles as the compact read of a pipeline for the
// split-screen case, where a chat opens a pipeline beside it and the canvas is
// too narrow to read as a graph.

import { useMemo } from 'react';
import {
  Button,
  Chip,
  EmptyState,
  SectionLabel,
  type ChipTone,
} from '@connorhoehn/ui-components/shared';

import type {
  PipelineDefinition,
  PipelineNode,
  TriggerNodeData,
  ValidationIssue,
} from '../../../types/pipeline';
import { metaFor } from '../nodes/typeMeta';
import { topologicalNodeOrder } from './topologicalNodeOrder';

// ---------------------------------------------------------------------------
// Row styling — a plain, full-width, left-aligned button. Not a match for
// any ui-components list-item composite: every row here mixes an ordinal, an
// icon, a two-line label and an optional trailing chip, which is exactly the
// bespoke shape ConfigPanel's own run rows hand-roll for the same reason.
// ---------------------------------------------------------------------------

const ROW_CLASS =
  'flex w-full items-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-left font-[inherit] text-xs text-text-primary cursor-pointer hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent';

// ---------------------------------------------------------------------------
// Trigger copy
// ---------------------------------------------------------------------------

/**
 * One line describing how the pipeline starts.
 *
 * The trigger is the only node whose configuration changes what the pipeline
 * *is* rather than what it does, so it earns its own line above the step list.
 */
/**
 * How this pipeline starts, in a sentence.
 *
 * `triggerType` is a coarse enum with no value for "the platform starts this
 * one itself", so the pipelines that ARE started that way — the /doc commands,
 * the recording and caption hooks, the suggestion-review apply path — carry a
 * placeholder enum and put the real answer in the node's `label`: "Suggestion
 * reviewed", "/doc command", "Recording ready", "Walker batch".
 *
 * This used to render the placeholder and drop the label, so `document-agent-
 * review` — which runs when a person accepts a suggestion — announced "Runs on
 * a schedule." on the summary rail. Nine of the seventeen definitions on the
 * system described themselves wrongly, and the schedule ones sent the reader
 * looking for a cron expression that was never there.
 *
 * So: an authored label wins over a placeholder enum, and the enum is only
 * trusted where it carries something concrete with it — a cron expression, a
 * webhook path, a document type. The proper fix is a trigger type that means
 * "started by the platform"; that is a change to the shared type and to every
 * definition that uses it, and it does not have to happen before the rail
 * stops making things up.
 */
/**
 * The second line of a step row: what tells this step apart from the next one
 * of the same kind.
 *
 * It used to be the node id, which is fine for a seeded pipeline whose ids are
 * words — `read`, `apply` — and useless for anything made in the app, where the
 * id is a UUID. Content Moderation showed two Actions distinguished only by
 * `71f87995-…` and `adc992b0-…`, which answers nothing anyone would ask.
 *
 * An authored label first, then the kind, which at least separates an
 * `image:crop` from an `image:resize`. A UUID is never shown: it is not an
 * answer to "which step is this".
 */
/**
 * One entry per KIND of problem, not one per node.
 *
 * Content Moderation raises "has no error handler" five times, once per
 * action. In the rail — 552px beside a conversation — that is a wall of the
 * same sentence, and the reader has to diff near-identical lines to see how
 * many steps are involved. The count is the information; the repetition is not.
 *
 * Grouped on the code AND the message, not the code alone. Most of these
 * messages name their node — "llm node 'claude-sonnet-4-6' has no error
 * handler" — so collapsing by code alone put one node's sentence over a group
 * that included four others it was not about. Only sentences that are actually
 * identical collapse, which compresses less and never misattributes.
 *
 * Errors stay one-per-node: a blocking problem is something you fix one at a
 * time, and there are rarely five.
 */
interface GroupedIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  nodeIds: string[];
}

export function groupIssues(issues: ValidationIssue[]): GroupedIssue[] {
  const out: GroupedIssue[] = [];
  const byCode = new Map<string, GroupedIssue>();
  for (const issue of issues) {
    const severity = issue.severity === 'error' ? 'error' : 'warning';
    if (severity === 'error') {
      out.push({ code: issue.code, severity, message: issue.message, nodeIds: issue.nodeId ? [issue.nodeId] : [] });
      continue;
    }
    const key = `${issue.code} ${issue.message}`;
    const existing = byCode.get(key);
    if (existing) {
      if (issue.nodeId) existing.nodeIds.push(issue.nodeId);
      continue;
    }
    const group: GroupedIssue = {
      code: issue.code, severity, message: issue.message,
      nodeIds: issue.nodeId ? [issue.nodeId] : [],
    };
    byCode.set(key, group);
    out.push(group);
  }
  return out;
}

// Severity → Chip tone, shared by the step-row issue badge and the issue
// list's leading glyph.
function severityTone(severity: 'error' | 'warning'): ChipTone {
  return severity === 'error' ? 'danger' : 'warning';
}

function subtitleFor(node: PipelineNode): string {
  const label = (node.data as { label?: unknown } | undefined)?.label;
  if (typeof label === 'string' && label.trim()) return label.trim();
  // A namespaced kind adds something the title does not — the title says
  // "Crop", this says `image:crop`. A built-in does not: "Action" over
  // "action" is the same word twice, so it stays blank.
  if (node.type?.includes(':')) return node.type;
  return '';
}

function describeTrigger(node: PipelineNode | undefined): string {
  if (!node) return 'No trigger — this pipeline cannot start on its own.';
  const data = node.data as TriggerNodeData & { label?: unknown };
  const label = typeof data?.label === 'string' ? data.label.trim() : '';
  switch (data?.triggerType) {
    case 'manual':
      return label ? `Starts on: ${label}.` : 'Runs when someone presses Run.';
    case 'platform':
      // The type says who starts it; the label says which event. Without a
      // label there is nothing more honest to say than who.
      return label ? `Starts on: ${label}.` : 'Started by the platform.';
    case 'document.finalize':
      return data.documentTypeId
        ? `Runs when a ${data.documentTypeId} document is finalised.`
        : 'Runs when a document is finalised.';
    case 'document.submit':
      return data.documentTypeId
        ? `Runs when a ${data.documentTypeId} document is submitted.`
        : 'Runs when a document is submitted.';
    case 'document.comment':
      return data.documentTypeId
        ? `Runs when a ${data.documentTypeId} document is commented on.`
        : 'Runs when a document is commented on.';
    case 'schedule':
      if (data.schedule) return `Runs on a schedule (${data.schedule}).`;
      // No cron expression — this is the placeholder, not a real schedule.
      return label
        ? `Starts on: ${label}.`
        : 'Started by the platform rather than on a fixed schedule.';
    case 'webhook':
      if (data.webhookPath) return `Runs when POSTed to ${data.webhookPath}.`;
      return label ? `Starts on: ${label}.` : 'Runs when its webhook is called.';
    default:
      return 'Trigger is not configured yet.';
  }
}

// ---------------------------------------------------------------------------

export interface PipelineOverviewProps {
  definition: PipelineDefinition | null;
  issues: ValidationIssue[];
  onSelectNode: (nodeId: string) => void;
}

/**
 * Read-only summary of the whole pipeline, for the idle right rail.
 *
 * Every step and every issue is a button that selects the node it refers to,
 * which is how you get from "this warning mentions `apply`" to the node without
 * hunting for it on a canvas that may be scrolled somewhere else entirely.
 */
export default function PipelineOverview({
  definition,
  issues,
  onSelectNode,
}: PipelineOverviewProps) {
  const nodeById = useMemo(
    () => new Map((definition?.nodes ?? []).map((n) => [n.id, n])),
    [definition],
  );

  // Execution order, not authoring order: the list should read the way the
  // pipeline runs. `topologicalNodeOrder` already tolerates cycles by pushing
  // the unresolvable remainder onto the end.
  const ordered = useMemo(
    () => (definition ? topologicalNodeOrder(definition) : []),
    [definition],
  );

  /**
   * Which branch a step sits on, when it sits on one.
   *
   * A flat numbered list is a lie about a branching pipeline. Content
   * Moderation reads "4 Condition, 5 Action, 6 Action" — and 5 and 6 are not
   * consecutive steps, they are the two SIDES of step 4. On the panel whose
   * whole job is to convey shape, that was the one thing it got wrong.
   *
   * Only the handle carries this. `true`/`false` on a condition,
   * `branch-N` on a fork, `approved`/`rejected` on an approval, `error`
   * anywhere — a step reached by a plain `out` edge is not on a branch and
   * gets nothing, so the common linear pipeline reads exactly as before.
   */
  const branchByNode = useMemo(() => {
    const out = new Map<string, string>();
    if (!definition) return out;
    for (const edge of definition.edges) {
      const handle = edge.sourceHandle;
      if (!handle || handle === 'out' || handle.startsWith('in')) continue;
      if (handle === 'true') out.set(edge.target, 'if true');
      else if (handle === 'false') out.set(edge.target, 'if false');
      else if (handle === 'approved') out.set(edge.target, 'if approved');
      else if (handle === 'rejected') out.set(edge.target, 'if rejected');
      else if (handle === 'error') out.set(edge.target, 'on failure');
      else if (/^branch-\d+$/.test(handle)) {
        out.set(edge.target, `branch ${Number(handle.slice('branch-'.length)) + 1}`);
      } else out.set(edge.target, handle);
    }
    return out;
  }, [definition]);

  const trigger = useMemo(
    () => definition?.nodes.find((n) => n.type === 'trigger'),
    [definition],
  );

  if (!definition) {
    return (
      <div className="box-border h-full overflow-y-auto px-3.5 pb-6 pt-4" data-testid="pipeline-overview">
        <EmptyState size="sm" title="No pipeline loaded." />
      </div>
    );
  }

  // Counts every node, trigger included, because the list below numbers them
  // all — a subtitle reading "1 step" above a list ending at 2 just reads wrong.
  const stepCount = definition.nodes.length;
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return (
    <div
      className="box-border flex h-full flex-col gap-5 overflow-y-auto px-3.5 pb-6 pt-4"
      data-testid="pipeline-overview"
    >
      <header>
        <h2 className="m-0 text-[15px] font-[650] leading-[1.3] text-text-primary">
          {definition.name}
        </h2>
        <p className="m-0 mt-1.5 text-xs leading-[1.5] text-text-secondary">
          {`v${definition.version} · ${definition.status} · `}
          {stepCount === 1 ? '1 step' : `${stepCount} steps`}
          {definition.edges.length === 0 && stepCount > 0 ? ' · not wired up' : ''}
        </p>
      </header>

      <section>
        <SectionLabel as="div" className="mb-2 text-[10px]">
          Starts
        </SectionLabel>
        {trigger ? (
          <Button
            type="button"
            variant="ghost"
            className={ROW_CLASS}
            onClick={() => onSelectNode(trigger.id)}
            data-testid="overview-trigger"
          >
            <span aria-hidden="true">{metaFor(trigger.type).icon}</span>
            <span>{describeTrigger(trigger)}</span>
          </Button>
        ) : (
          <p className="m-0 text-xs text-text-secondary">{describeTrigger(undefined)}</p>
        )}
      </section>

      <section>
        <SectionLabel as="div" className="mb-2 text-[10px]">
          Steps in order
        </SectionLabel>
        {ordered.length === 0 ? (
          <EmptyState size="sm" title="This pipeline has no steps yet." />
        ) : (
          <ol className="m-0 list-none p-0">
            {ordered.map((id, index) => {
              const node = nodeById.get(id);
              if (!node) return null;
              const meta = metaFor(node.type);
              const issueHere = issues.find((i) => i.nodeId === id);
              const branch = branchByNode.get(id);
              return (
                <li key={id}>
                  <Button
                    type="button"
                    variant="ghost"
                    className={ROW_CLASS}
                    onClick={() => onSelectNode(id)}
                    data-testid={`overview-step-${id}`}
                  >
                    <span className="min-w-4 pt-0.5 text-[10px] tabular-nums text-text-secondary">
                      {index + 1}
                    </span>
                    <span aria-hidden="true">{meta.icon}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-[550]">
                        {meta.name}
                        {branch ? (
                          // Says this step is a SIDE of the one that branched,
                          // not the step after it.
                          <Chip
                            tone="neutral"
                            size="xs"
                            className="ml-1.5"
                            data-testid={`overview-branch-${id}`}
                          >
                            {branch}
                          </Chip>
                        ) : null}
                      </span>
                      <span className="block truncate text-[11px] text-text-secondary">
                        {subtitleFor(node)}
                      </span>
                    </span>
                    {issueHere ? (
                      <Chip tone={severityTone(issueHere.severity)} size="xs" title={issueHere.message}>
                        {issueHere.severity === 'error' ? '✗' : '⚠'}
                      </Chip>
                    ) : null}
                  </Button>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {issues.length > 0 ? (
        <section>
          <SectionLabel as="div" className="mb-2 text-[10px]">
            {errors.length > 0 ? 'Blocking publish' : 'Worth a look'}
          </SectionLabel>
          <ul className="m-0 list-none p-0">
            {groupIssues([...errors, ...warnings]).map((issue, i) => (
              <li key={`${issue.code}-${issue.nodeIds[0] ?? i}`}>
                <Button
                  type="button"
                  variant="ghost"
                  className={ROW_CLASS}
                  disabled={issue.nodeIds.length === 0}
                  onClick={() => issue.nodeIds[0] && onSelectNode(issue.nodeIds[0])}
                  data-testid={`overview-issue-${issue.code}`}
                >
                  <Chip tone={severityTone(issue.severity)} size="xs">
                    {issue.severity === 'error' ? '✗' : '⚠'}
                  </Chip>
                  <span className="min-w-0 flex-1">
                    {issue.nodeIds.length > 0 ? (
                      <span className="block font-[550]">
                        {issue.nodeIds
                          .map((n) => {
                            const found = nodeById.get(n);
                            return found ? metaFor(found.type).name : n;
                          })
                          // Name them all: "which five steps" is the question
                          // a grouped warning immediately raises.
                          .join(', ')}
                        {issue.nodeIds.length > 1 ? (
                          <span className="font-normal text-text-secondary">
                            {` — ${issue.nodeIds.length} steps`}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                    <span className="block text-[11px] text-text-secondary">{issue.message}</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
