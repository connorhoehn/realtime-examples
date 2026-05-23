// e2e/verifiers/ddbVerifier.ts
//
// Assertions on DynamoDB-local state. The local Tilt cluster runs
// dynamodb-local exposed on host port 18000 (see Tiltfile
// HOST_PORT_DYNAMODB). All table names accept an optional
// `DDB_TABLE_PREFIX` env var that namespaces tables when multiple
// project agents share one DDB instance — the verifier resolves the
// prefix at call time so a single instance can be reused across tests.
//
// Tables touched by the gateway + platform-api video stack:
//   hangout-rooms                       PK orgId, SK roomId
//   hangout-room-members                PK roomId, SK userId
//   video-call-recordings               PK callId, SK recordingId
//   video-call-recording-participants   PK userId, SK startedAtRecordingId
//   call-session-bindings               PK callId, SK sessionId
//     GSI sessionId-index, lobbyName-index
//   document-video-sessions             PK documentId, SK sessionId
//
// The verifier wraps `@aws-sdk/lib-dynamodb` DocumentClient for
// auto-marshalling. Read-only ops are safe; cleanup helpers are
// explicit `deleteRoom` / `deleteRecording` calls.

import {
  DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  ScanCommand,
  DeleteCommand,
} from '@aws-sdk/lib-dynamodb';

const DEFAULT_ENDPOINT = process.env.DDB_ENDPOINT ?? 'http://localhost:18000';
const DEFAULT_REGION = process.env.AWS_REGION ?? 'us-east-1';
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_TIMEOUT_MS = 30_000;

const tablePrefix = (): string => process.env.DDB_TABLE_PREFIX ?? '';
const tn = (base: string): string => `${tablePrefix()}${base}`;

export interface DdbVerifierOptions {
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export interface HangoutRoom {
  orgId: string;
  roomId: string;
  slug: string;
  name?: string;
  createdAt?: string;
  lastActiveAt?: string;
  [k: string]: unknown;
}

export interface CallRecording {
  callId: string;
  recordingId: string;
  channelArn?: string;
  lobbyName?: string;
  startedAt?: string;
  endedAt?: string;
  status?: string;
  [k: string]: unknown;
}

export class DdbVerifier {
  private readonly client: DynamoDBDocumentClient;

  constructor(opts: DdbVerifierOptions = {}) {
    const raw = new DynamoDBClient({
      endpoint: opts.endpoint ?? DEFAULT_ENDPOINT,
      region: opts.region ?? DEFAULT_REGION,
      credentials: {
        accessKeyId: opts.accessKeyId ?? 'x',
        secretAccessKey: opts.secretAccessKey ?? 'x',
      },
    });
    this.client = DynamoDBDocumentClient.from(raw, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  // ── Rooms ───────────────────────────────────────────────────────────

  async getRoom(orgId: string, slug: string): Promise<HangoutRoom | null> {
    // slug is the GSI key, not the SK — Query orgId-slug-index.
    const out = await this.client.send(
      new QueryCommand({
        TableName: tn('hangout-rooms'),
        IndexName: 'orgId-slug-index',
        KeyConditionExpression: 'orgId = :o AND slug = :s',
        ExpressionAttributeValues: { ':o': orgId, ':s': slug },
        Limit: 1,
      }),
    );
    const item = (out.Items ?? [])[0] as HangoutRoom | undefined;
    return item ?? null;
  }

  async listRooms(orgId: string): Promise<HangoutRoom[]> {
    const out = await this.client.send(
      new QueryCommand({
        TableName: tn('hangout-rooms'),
        KeyConditionExpression: 'orgId = :o',
        ExpressionAttributeValues: { ':o': orgId },
      }),
    );
    return (out.Items ?? []) as HangoutRoom[];
  }

  // ── Recordings ──────────────────────────────────────────────────────

  async getRecording(callId: string, recordingId: string): Promise<CallRecording | null> {
    const out = await this.client.send(
      new GetCommand({
        TableName: tn('video-call-recordings'),
        Key: { callId, recordingId },
      }),
    );
    return (out.Item as CallRecording | undefined) ?? null;
  }

  async listRecordings(callId: string): Promise<CallRecording[]> {
    const out = await this.client.send(
      new QueryCommand({
        TableName: tn('video-call-recordings'),
        KeyConditionExpression: 'callId = :c',
        ExpressionAttributeValues: { ':c': callId },
      }),
    );
    return (out.Items ?? []) as CallRecording[];
  }

  async listRecordingsByUser(userId: string): Promise<Array<Record<string, unknown>>> {
    const out = await this.client.send(
      new QueryCommand({
        TableName: tn('video-call-recording-participants'),
        KeyConditionExpression: 'userId = :u',
        ExpressionAttributeValues: { ':u': userId },
      }),
    );
    return (out.Items ?? []) as Array<Record<string, unknown>>;
  }

  async listRecordingsByLobby(lobbyName: string): Promise<CallRecording[]> {
    // No direct GSI on video-call-recordings for lobbyName — resolve via
    // call-session-bindings.lobbyName-index → callId → recordings query.
    const bindings = await this.client.send(
      new QueryCommand({
        TableName: tn('call-session-bindings'),
        IndexName: 'lobbyName-index',
        KeyConditionExpression: 'lobbyName = :l',
        ExpressionAttributeValues: { ':l': lobbyName },
        ScanIndexForward: false,
      }),
    );
    const callIds = new Set<string>();
    for (const b of bindings.Items ?? []) {
      const c = (b as Record<string, unknown>).callId;
      if (typeof c === 'string') callIds.add(c);
    }
    const out: CallRecording[] = [];
    for (const callId of callIds) {
      out.push(...(await this.listRecordings(callId)));
    }
    return out;
  }

  // ── Video sessions (document hangouts) ──────────────────────────────

  async getVideoSession(documentId: string, sessionId: string): Promise<Record<string, unknown> | null> {
    const out = await this.client.send(
      new GetCommand({
        TableName: tn('document-video-sessions'),
        Key: { documentId, sessionId },
      }),
    );
    return (out.Item as Record<string, unknown> | undefined) ?? null;
  }

  async listVideoSessions(documentId: string): Promise<Array<Record<string, unknown>>> {
    const out = await this.client.send(
      new QueryCommand({
        TableName: tn('document-video-sessions'),
        KeyConditionExpression: 'documentId = :d',
        ExpressionAttributeValues: { ':d': documentId },
      }),
    );
    return (out.Items ?? []) as Array<Record<string, unknown>>;
  }

  // ── Call bindings ───────────────────────────────────────────────────

  async getCallBinding(callId: string, sessionId: string): Promise<Record<string, unknown> | null> {
    const out = await this.client.send(
      new GetCommand({
        TableName: tn('call-session-bindings'),
        Key: { callId, sessionId },
      }),
    );
    return (out.Item as Record<string, unknown> | undefined) ?? null;
  }

  async listCallBindings(): Promise<Array<Record<string, unknown>>> {
    // Full table scan — small in local dev (call lifecycles are short
    // and TTL'd at 7 days). Caller pays the cost; safer than silently
    // limiting page size.
    const items: Array<Record<string, unknown>> = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const out: any = await this.client.send(
        new ScanCommand({
          TableName: tn('call-session-bindings'),
          ExclusiveStartKey,
        }),
      );
      items.push(...((out.Items ?? []) as Array<Record<string, unknown>>));
      ExclusiveStartKey = out.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }

  // ── Wait helpers ────────────────────────────────────────────────────

  async waitForRecording(
    callId: string,
    recordingId: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<CallRecording> {
    return this.poll(
      () => this.getRecording(callId, recordingId),
      timeoutMs,
      `recording (callId=${callId}, recordingId=${recordingId})`,
    );
  }

  async waitForRecordingByLobby(
    lobbyName: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<CallRecording> {
    return this.poll(
      async () => {
        const items = await this.listRecordingsByLobby(lobbyName);
        return items.length > 0 ? items[0] : null;
      },
      timeoutMs,
      `recording for lobby ${lobbyName}`,
    );
  }

  // ── Cleanup ─────────────────────────────────────────────────────────

  async deleteRoom(orgId: string, slug: string): Promise<void> {
    const room = await this.getRoom(orgId, slug);
    if (!room) return;
    await this.client.send(
      new DeleteCommand({
        TableName: tn('hangout-rooms'),
        Key: { orgId: room.orgId, roomId: room.roomId },
      }),
    );
  }

  async deleteRecording(callId: string, recordingId: string): Promise<void> {
    await this.client.send(
      new DeleteCommand({
        TableName: tn('video-call-recordings'),
        Key: { callId, recordingId },
      }),
    );
  }

  // ── Internal ────────────────────────────────────────────────────────

  private async poll<T>(
    fn: () => Promise<T | null>,
    timeoutMs: number,
    label: string,
  ): Promise<T> {
    const start = Date.now();
    let attempts = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      attempts++;
      try {
        const v = await fn();
        if (v) return v;
      } catch {
        /* swallow + retry — table may not exist yet */
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `DdbVerifier: timed out after ${timeoutMs}ms (${attempts} attempts) waiting for ${label}`,
        );
      }
      await sleep(DEFAULT_POLL_INTERVAL_MS);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
