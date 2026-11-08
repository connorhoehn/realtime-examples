// src/services/approval-authz.ts
//
// Phase 52 — pluggable authorization predicate for pipeline approval
// resolution. Today's default is an env-driven allowlist (comma-separated
// userIds in PIPELINE_APPROVERS). The predicate is exported as a
// function-type so future implementations can attach roles, per-pipeline
// owners, or external policy service lookups without changing callers.
//
// Default policy semantics:
//   - PIPELINE_APPROVERS set + non-empty  → allowlist check (member-only)
//   - PIPELINE_APPROVERS unset OR empty   → default-deny in production,
//                                            default-allow in dev/test
//     (driven by NODE_ENV ∈ {'production', 'prod'}).
//
// Operators flipping into production with no allowlist will see the
// fail-closed behavior; the warning is emitted once at predicate
// construction time so it's visible in the gateway startup log.

import { insecureDevMode } from '../middleware/skip-auth-guard';

export type ApprovalAuthzPredicate = (
  userId: string | null | undefined,
  pipelineId: string | null | undefined,
  runId: string | null | undefined,
  stepId: string | null | undefined,
) => Promise<boolean>;

interface DefaultApprovalAuthzOptions {
  /** Override NODE_ENV-driven default. Used in tests. */
  defaultAllow?: boolean;
  /** Override the env-driven allowlist. Comma-separated string or array. */
  approvers?: string | string[];
  /** Logger for the one-shot startup warning. */
  logger?: { warn?: (...args: any[]) => void; info?: (...args: any[]) => void };
}

function parseAllowlist(raw: string | string[] | undefined): Set<string> {
  if (!raw) return new Set();
  if (Array.isArray(raw)) {
    return new Set(raw.map((s) => String(s).trim()).filter((s) => s.length > 0));
  }
  return new Set(
    String(raw)
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}


/** `prod` / `PRODUCTION` spellings: the shared helper only knows the exact string. */
function isProdAlias(): boolean {
  const env = (process.env.NODE_ENV || '').toLowerCase();
  return env === 'production' || env === 'prod';
}

/**
 * Build the default allowlist-based approval predicate.
 *
 * - If the allowlist is non-empty: only members may resolve approvals.
 * - If the allowlist is empty: defer to NODE_ENV — deny in prod,
 *   allow in dev/test.
 */
export function createDefaultApprovalAuthz(
  options: DefaultApprovalAuthzOptions = {},
): ApprovalAuthzPredicate {
  const raw = options.approvers !== undefined
    ? options.approvers
    : process.env.PIPELINE_APPROVERS;
  const allowlist = parseAllowlist(raw);
  const defaultAllow = options.defaultAllow !== undefined
    ? options.defaultAllow
    : insecureDevMode() && !isProdAlias();

  if (allowlist.size === 0 && !defaultAllow) {
    options.logger?.warn?.(
      '[approval-authz] PIPELINE_APPROVERS is unset/empty in production — ' +
      'all approval resolutions will be denied. Set PIPELINE_APPROVERS to a ' +
      'comma-separated list of userIds to enable approval moderation.',
    );
  } else if (allowlist.size === 0) {
    options.logger?.info?.(
      '[approval-authz] PIPELINE_APPROVERS not configured — default-allow ' +
      'mode (NODE_ENV is not production).',
    );
  } else {
    options.logger?.info?.(
      `[approval-authz] approval allowlist active (${allowlist.size} userIds)`,
    );
  }

  return async function canResolveApproval(
    userId: string | null | undefined,
    _pipelineId: string | null | undefined,
    _runId: string | null | undefined,
    _stepId: string | null | undefined,
  ): Promise<boolean> {
    if (!userId || typeof userId !== 'string') return false;
    if (allowlist.size > 0) return allowlist.has(userId);
    return defaultAllow;
  };
}

export default createDefaultApprovalAuthz;
