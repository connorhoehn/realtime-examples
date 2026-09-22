// frontend/src/components/pipelines/canvas/NodeSummary.tsx
//
// The line at the top of the Config tab that says what this node is for.
//
// The config panel had a "Docs" TAB sitting next to "Config", holding a page of
// per-type explanation. So the setting and its explanation were never on screen
// at the same time — you read one, switched tabs, read the other, switched
// back. That is the whole of "it's organised but it isn't clear what the
// settings do".
//
// Meanwhile every node type already carried a one-sentence description in
// TYPE_META.docs, written when the palette was built, and nothing rendered it
// anywhere at all.
//
// So this is mostly not new copy: it puts the sentence that already existed
// above the fields it describes, and leaves the Docs tab for the long form.
//
// The exception is server-registered kinds (`transcription:transcribe` and the
// fifty-odd others), which have no authored description — their handler is a
// bare execute() on the server, so TYPE_META falls back to boilerplate that
// ServerStepConfig already prints under its "Step kind" field. Repeating it
// here would put the same sentence on screen twice. What those nodes get
// instead is the one fact nothing else could tell them: whether this server can
// run the kind at all, which is what the step-kinds catalog answers.

import type { CSSProperties } from 'react';

import { chipStyle, colors } from '../../../constants/styles';
import { useStepKinds } from '../hooks/useStepKinds';
import type { KindStatus } from '../hooks/useStepKinds';

const wrapStyle: CSSProperties = {
  padding: '10px 12px',
  margin: '0 0 4px',
  background: colors.surfaceInset,
  borderBottom: `1px solid ${colors.border}`,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

const proseStyle: CSSProperties = {
  margin: 0,
  fontSize: 12,
  lineHeight: 1.5,
  color: colors.textSecondary,
};

const proseStyleSmall: CSSProperties = {
  ...proseStyle,
  fontSize: 11,
};

const kindRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 11,
};

export interface NodeSummaryProps {
  /** The node's kind, as stored — a NodeType or a server-registered string. */
  nodeType: string;
  /** One-sentence description from TYPE_META, when the type has one. */
  docs: string;
  /** True when `nodeType` is a server-registered kind rather than a built-in. */
  isServerStep: boolean;
}

/** The chip shown for a server-registered kind, or null while we don't know. */
function statusChip(status: KindStatus) {
  if (status === 'executable') {
    return (
      <span style={chipStyle('success')} data-testid="node-summary-kind-ok">
        registered
      </span>
    );
  }
  if (status === 'unrecognised') {
    return (
      <span style={chipStyle('danger')} data-testid="node-summary-kind-missing">
        no handler
      </span>
    );
  }
  return null;
}

/**
 * What this node is, above the fields that configure it.
 *
 * For a built-in type that is its description. For a server-registered kind it
 * is whether the server can run it — the one thing that is both knowable and
 * not already printed below, for a step whose behaviour lives on the other side
 * of the API. Renders nothing when it has nothing to add.
 */
export default function NodeSummary({ nodeType, docs, isServerStep }: NodeSummaryProps) {
  const { statusOf } = useStepKinds();
  const status = isServerStep ? statusOf(nodeType) : 'unknown';

  // A built-in type shows its description. A server kind shows its status —
  // and only once it is known, so the panel does not flicker a chip in on load.
  const body = isServerStep ? (
    status === 'unknown' ? null : (
      <div style={kindRowStyle}>
        {statusChip(status)}
        <span style={proseStyleSmall}>
          {status === 'executable'
            ? 'This server has a handler for this kind and can run the step.'
            : 'This server has no handler for this kind, so the step will fail when the pipeline runs.'}
        </span>
      </div>
    )
  ) : docs ? (
    <p style={proseStyle}>{docs}</p>
  ) : null;

  if (!body) return null;

  return (
    <div style={wrapStyle} data-testid="node-summary">
      {body}
    </div>
  );
}
