import type {
  PipelineRunSnapshot as DCPipelineRunSnapshot,
  PendingApprovalRow as DCPendingApprovalRow,
  PublicBusEvent,
  BusEvent as DCBusEvent,
  QueueInspector,
  DeadLetterQueue,
  ApplicationModuleDashboardData,
} from 'distributed-core';

export interface PipelineRunSnapshot extends Omit<Partial<DCPipelineRunSnapshot>, 'status'> {
  runId: string;
  pipelineId?: string;
  status?: string;
  [k: string]: unknown;
}

export interface BusEvent<T = unknown> extends Partial<PublicBusEvent<T>> {
  type: string;
  payload?: T;
  version?: number;
  at?: string;
  [k: string]: unknown;
}

export interface PipelineBridge {
  trigger?(args: {
    pipelineId: string;
    definition?: unknown;
    triggerPayload?: unknown;
    triggeredBy: { userId: string };
    breakpoints?: string[];
  }): Promise<{ runId: string }>;
  resolveBreakpoint?(
    runId: string,
    stepId: string,
    action?: 'continue' | 'step_over' | 'resume_all',
  ): void;
  getRun(runId: string): Promise<PipelineRunSnapshot | null> | PipelineRunSnapshot | null;
  getHistory(runId: string, fromVersion: number): Promise<BusEvent[]> | BusEvent[];
  resolveApproval(
    runId: string,
    stepId: string,
    userId: string,
    decision: 'approve' | 'reject',
    comment?: string,
  ): Promise<void> | void;
  listRuns?(
    pipelineId: string,
    opts: { limit: number; cursor?: string },
  ): Promise<{ runs: PipelineRunSnapshot[]; nextCursor?: string }>
    | { runs: PipelineRunSnapshot[]; nextCursor?: string };
  listActiveRuns?(): Promise<PipelineRunSnapshot[]> | PipelineRunSnapshot[];
  cancelRun?(runId: string, userId: string): Promise<void> | void;
  getPendingApprovals?(): Promise<PendingApprovalRow[]> | PendingApprovalRow[];
  getLastEventAt?(): number | null;
  getMetrics?(): Promise<PipelineBridgeMetrics> | PipelineBridgeMetrics;
  /**
   * Pass-through of `ApplicationModule.getDashboardData()` (distributed-core
   * `src/applications/types.ts:74`). Returns the module's own ready-to-render
   * dashboard payload — chart definitions, summary KPIs, and alerts — so the
   * frontend can render a uniform module-driven observability section instead
   * of hand-rolling the same shape from `getMetrics()`.
   */
  getDashboardData?(): Promise<ApplicationModuleDashboardData> | ApplicationModuleDashboardData;
  getInspector?(): QueueInspector<PipelineRunSnapshot>;
  getDLQ?(): DeadLetterQueue<DCBusEvent> | null;
}

export interface PipelineBridgeMetrics {
  runsStarted?: number;
  runsCompleted?: number;
  runsFailed?: number;
  runsActive?: number;
  runsAwaitingApproval?: number;
  avgDurationMs?: number;
  llmTokensIn?: number;
  llmTokensOut?: number;
  avgFirstTokenLatencyMs?: number;
  asOf?: string;
  [k: string]: unknown;
}

export type PendingApprovalRow = DCPendingApprovalRow;

let bridge: PipelineBridge | null = null;

export function setPipelineBridge(b: PipelineBridge | null): void {
  bridge = b;
}

export function getPipelineBridge(): PipelineBridge | null {
  return bridge;
}
