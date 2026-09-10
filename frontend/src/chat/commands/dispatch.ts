// frontend/src/chat/commands/dispatch.ts
//
// The one route every server-backed command goes through:
//   POST {apiBaseUrl}/api/chat/commands/:trigger/run
// platform-api picks the pipeline, starts the run and answers 202 with the
// card metadata the client posts into the thread. The client never knows a
// pipeline id up front — that is the server's decision, and this is what lets
// an embedding project add a command without teaching the app its pipeline.

import { requestPipelineRun } from '@connorhoehn/realtime-modules/client/pipelines';
import type { ChatCommandContext, ChatCommandOutcome } from '@connorhoehn/ui-components/social';

export interface ServerCommandBody {
  channel: string;
  text: string;
  argumentText?: string;
  argument?: { id: string; label: string };
  documentId?: string;
  /** True when the caller posts the returned card itself; the pipeline then skips its own. */
  clientPostsCard?: boolean;
  requestedByName?: string;
  extra?: Record<string, unknown>;
}

export interface ServerCommandResponse {
  runId: string;
  pipelineId: string;
  /** `{ kind:'agent-run', command, instruction, runId, pipelineId, documentId?, agent }` */
  card: Record<string, unknown>;
}

/** `/doc` → `doc`: the path segment for a trigger. */
export function triggerSlug(trigger: string): string {
  return trigger.replace(/^\//, '').toLowerCase();
}

/**
 * The card as the thread's renderer reads it. The server names the agent as
 * `agent: { userId, displayName }`; `AgentRunCard` reads `agentName`. Both
 * spellings are kept so a card posted today still reads on either side.
 */
export function normalizeCard(card: Record<string, unknown>, res: Pick<ServerCommandResponse, 'runId' | 'pipelineId'>): Record<string, unknown> {
  const agent = card.agent as { userId?: string; displayName?: string } | undefined;
  return {
    ...card,
    kind: 'agent-run',
    runId: res.runId,
    pipelineId: res.pipelineId,
    ...(agent && typeof agent === 'object' && typeof agent.displayName === 'string' && typeof card.agentName !== 'string' ? { agentName: agent.displayName } : {}),
    ...(agent && typeof agent === 'object' && typeof agent.userId === 'string' && typeof card.agentUserId !== 'string' ? { agentUserId: agent.userId } : {}),
  };
}

/**
 * What a command may add to the CARD without it going over the wire. The
 * document's title is the one so far: the server knows the id it was handed,
 * not the name; the card's expanded "Document" row reads
 * `metadata.documentTitle` (uic `agentRunRefFromMetadata`) until the run's
 * live details carry one.
 */
export interface ServerCommandCardExtras {
  documentTitle?: string;
}

/** Starts `trigger` on the server and shapes the answer as a `run` outcome. */
export async function dispatchServerCommand(
  apiBaseUrl: string,
  ctx: Pick<ChatCommandContext, 'idToken' | 'channel' | 'text' | 'argumentText' | 'user'>,
  trigger: string,
  body: Omit<ServerCommandBody, 'channel' | 'text' | 'requestedByName'> & Partial<Pick<ServerCommandBody, 'text'>> & ServerCommandCardExtras,
  echo?: string,
): Promise<ChatCommandOutcome> {
  if (!ctx.idToken) throw new Error('Not signed in.');
  const documentTitle = body.documentTitle?.trim();
  const res = await requestPipelineRun<ServerCommandResponse>(apiBaseUrl, ctx.idToken, `/api/chat/commands/${encodeURIComponent(triggerSlug(trigger))}/run`, {
    channel: ctx.channel,
    text: body.text ?? ctx.text,
    ...(body.argumentText !== undefined ? { argumentText: body.argumentText } : ctx.argumentText ? { argumentText: ctx.argumentText } : {}),
    ...(body.argument ? { argument: body.argument } : {}),
    ...(body.documentId ? { documentId: body.documentId } : {}),
    requestedByName: ctx.user.displayName,
    // The app posts the dispatcher's card itself (so it updates live); a
    // pipeline's publish step must not post a second one.
    clientPostsCard: true,
    ...(body.extra ? { extra: body.extra } : {}),
  } satisfies ServerCommandBody);
  return {
    kind: 'run',
    runId: res.runId,
    pipelineId: res.pipelineId,
    card: normalizeCard({ ...(res.card ?? {}), ...(documentTitle ? { documentTitle } : {}) }, res),
    ...(echo ? { echo } : {}),
  };
}
