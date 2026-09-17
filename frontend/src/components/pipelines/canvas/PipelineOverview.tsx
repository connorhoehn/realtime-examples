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
import type { CSSProperties } from 'react';

import type {
  PipelineDefinition,
  PipelineNode,
  TriggerNodeData,
  ValidationIssue,
} from '../../../types/pipeline';
import { chipStyle, colors } from '../../../constants/styles';
import { metaFor } from '../nodes/typeMeta';
import { topologicalNodeOrder } from './topologicalNodeOrder';

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const wrapStyle: CSSProperties = {
  padding: '16px 14px 24px',
  display: 'flex',
  flexDirection: 'column',
  gap: 20,
  overflowY: 'auto',
  height: '100%',
  boxSizing: 'border-box',
};

const sectionLabelStyle: CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: colors.textTertiaryStrong,
  margin: '0 0 8px',
};

const titleStyle: CSSProperties = {
  fontSize: 15,
  fontWeight: 650,
  color: colors.textPrimary,
  margin: 0,
  lineHeight: 1.3,
};

const subtitleStyle: CSSProperties = {
  fontSize: 12,
  color: colors.textSecondary,
  margin: '6px 0 0',
  lineHeight: 1.5,
};

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  width: '100%',
  padding: '7px 8px',
  border: '1px solid transparent',
  borderRadius: 6,
  background: 'transparent',
  font: 'inherit',
  fontSize: 12,
  color: colors.textPrimary,
  textAlign: 'left',
  cursor: 'pointer',
};

const ordinalStyle: CSSProperties = {
  minWidth: 16,
  fontSize: 10,
  fontVariantNumeric: 'tabular-nums',
  color: colors.textTertiaryStrong,
  paddingTop: 2,
};

const emptyStyle: CSSProperties = {
  fontSize: 12,
  color: colors.textSecondary,
  margin: 0,
};

// ---------------------------------------------------------------------------
// Trigger copy
// ---------------------------------------------------------------------------

/**
 * One line describing how the pipeline starts.
 *
 * The trigger is the only node whose configuration changes what the pipeline
 * *is* rather than what it does, so it earns its own line above the step list.
 */
function describeTrigger(node: PipelineNode | undefined): string {
  if (!node) return 'No trigger — this pipeline cannot start on its own.';
  const data = node.data as TriggerNodeData;
  switch (data?.triggerType) {
    case 'manual':
      return 'Runs when someone presses Run.';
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
      return data.schedule
        ? `Runs on a schedule (${data.schedule}).`
        : 'Runs on a schedule.';
    case 'webhook':
      return data.webhookPath
        ? `Runs when POSTed to ${data.webhookPath}.`
        : 'Runs when its webhook is called.';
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

  const trigger = useMemo(
    () => definition?.nodes.find((n) => n.type === 'trigger'),
    [definition],
  );

  if (!definition) {
    return (
      <div style={wrapStyle}>
        <p style={emptyStyle}>No pipeline loaded.</p>
      </div>
    );
  }

  // Counts every node, trigger included, because the list below numbers them
  // all — a subtitle reading "1 step" above a list ending at 2 just reads wrong.
  const stepCount = definition.nodes.length;
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return (
    <div style={wrapStyle} data-testid="pipeline-overview">
      <header>
        <h2 style={titleStyle}>{definition.name}</h2>
        <p style={subtitleStyle}>
          {`v${definition.version} · ${definition.status} · `}
          {stepCount === 1 ? '1 step' : `${stepCount} steps`}
          {definition.edges.length === 0 && stepCount > 0 ? ' · not wired up' : ''}
        </p>
      </header>

      <section>
        <p style={sectionLabelStyle}>Starts</p>
        {trigger ? (
          <button
            type="button"
            style={rowStyle}
            onClick={() => onSelectNode(trigger.id)}
            data-testid="overview-trigger"
          >
            <span aria-hidden="true">{metaFor(trigger.type).icon}</span>
            <span>{describeTrigger(trigger)}</span>
          </button>
        ) : (
          <p style={emptyStyle}>{describeTrigger(undefined)}</p>
        )}
      </section>

      <section>
        <p style={sectionLabelStyle}>Steps in order</p>
        {ordered.length === 0 ? (
          <p style={emptyStyle}>This pipeline has no steps yet.</p>
        ) : (
          <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {ordered.map((id, index) => {
              const node = nodeById.get(id);
              if (!node) return null;
              const meta = metaFor(node.type);
              const issueHere = issues.find((i) => i.nodeId === id);
              return (
                <li key={id}>
                  <button
                    type="button"
                    style={rowStyle}
                    onClick={() => onSelectNode(id)}
                    data-testid={`overview-step-${id}`}
                  >
                    <span style={ordinalStyle}>{index + 1}</span>
                    <span aria-hidden="true">{meta.icon}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontWeight: 550 }}>{meta.name}</span>
                      <span
                        style={{
                          display: 'block',
                          color: colors.textSecondary,
                          fontSize: 11,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {id}
                      </span>
                    </span>
                    {issueHere ? (
                      <span
                        style={chipStyle(issueHere.severity === 'error' ? 'danger' : 'warning')}
                        title={issueHere.message}
                      >
                        {issueHere.severity === 'error' ? '✗' : '⚠'}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {issues.length > 0 ? (
        <section>
          <p style={sectionLabelStyle}>
            {errors.length > 0 ? 'Blocking publish' : 'Worth a look'}
          </p>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {[...errors, ...warnings].map((issue, i) => (
              <li key={`${issue.code}-${issue.nodeId ?? issue.edgeId ?? i}`}>
                <button
                  type="button"
                  style={rowStyle}
                  disabled={!issue.nodeId}
                  onClick={() => issue.nodeId && onSelectNode(issue.nodeId)}
                  data-testid={`overview-issue-${issue.code}`}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      color:
                        issue.severity === 'error' ? colors.state.failed : colors.state.awaiting,
                    }}
                  >
                    {issue.severity === 'error' ? '✗' : '⚠'}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    {issue.nodeId ? (
                      <span style={{ display: 'block', fontWeight: 550 }}>
                        {nodeById.get(issue.nodeId)
                          ? metaFor((nodeById.get(issue.nodeId) as PipelineNode).type).name
                          : issue.nodeId}
                      </span>
                    ) : null}
                    <span style={{ display: 'block', color: colors.textSecondary, fontSize: 11 }}>
                      {issue.message}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
