// doc-presence-access.ts — who may see who is on a document (NFR #7).
//
// The presence channel of a document is `doc:<documentId>` (the deck editor's
// `useDeckPresence`). Its roster says who has the document open and which
// slide they are on, so a socket may subscribe to it, read it (`get`, the
// HTTP snapshot) or announce itself on it only when platform-api's
// `document:read` policy lets that user read the document (#135: owner,
// editor, viewer, member of its channel) — the same question #142 asks for a
// deck's run channel, through the same service-signed route.
//
// Decisions are cached per (user, document) for `ttlSec` here and in the
// cache Redis (`presence:docaccess:<user>|<doc>`), so a tab that re-sends its
// presence on every slide move, and a second replica, do not ask the platform
// again. A platform failure refuses.

import type { PlatformRunAccess, RunMetaKv } from '../pipeline-bridge/run-access';
import { skipAuthEnabled } from '../middleware/skip-auth-guard';

type Ctx = {
  userId?: unknown;
  orgId?: unknown;
  isAdmin?: unknown;
  channels?: unknown;
  documentGrantToken?: unknown;
} | null | undefined;

export const DOC_PRESENCE_PREFIX = 'doc:';

/** The document a presence channel names: `doc:<id>` or the raw `presence:doc:<id>`. */
export function documentOfPresenceChannel(channel: string): string | null {
  const rest = channel.startsWith(`presence:${DOC_PRESENCE_PREFIX}`)
    ? channel.slice(`presence:${DOC_PRESENCE_PREFIX}`.length)
    : channel.startsWith(DOC_PRESENCE_PREFIX) ? channel.slice(DOC_PRESENCE_PREFIX.length) : null;
  return rest && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(rest) ? rest : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

export class DocumentPresenceAccess {
  private readonly decisions = new Map<string, { allow: boolean; exp: number }>();

  /** Platform round trips made (for the heartbeat-cost measurement). */
  platformCalls = 0;

  constructor(
    private readonly platform: PlatformRunAccess,
    private readonly kv: RunMetaKv | null = null,
    private readonly ttlSec = 60,
  ) {}

  /** A document grant names its one document; a verified admin sees all. */
  private _shortcut(ctx: Ctx, documentId: string): boolean | null {
    if (ctx?.isAdmin === true && !skipAuthEnabled()) return true;
    if (str(ctx?.documentGrantToken)) {
      return Array.isArray(ctx?.channels) && (ctx!.channels as unknown[]).includes(`${DOC_PRESENCE_PREFIX}${documentId}`);
    }
    return null;
  }

  /** A decision already made on this replica (the raw-subscribe / restore check). */
  allowedSync(ctx: Ctx, documentId: string): boolean {
    const shortcut = this._shortcut(ctx, documentId);
    if (shortcut !== null) return shortcut;
    const userId = str(ctx?.userId);
    if (!userId) return false;
    const d = this.decisions.get(`${userId}|${documentId}`);
    return !!d && d.allow && d.exp > Date.now();
  }

  async authorize(ctx: Ctx, documentId: string): Promise<boolean> {
    const shortcut = this._shortcut(ctx, documentId);
    if (shortcut !== null) return shortcut;
    const userId = str(ctx?.userId);
    if (!userId) return false;
    const key = `${userId}|${documentId}`;
    const local = this.decisions.get(key);
    if (local && local.exp > Date.now()) return local.allow;
    if (this.kv && this.kv.isReady !== false) {
      try {
        const raw = await this.kv.get(`presence:docaccess:${key}`);
        if (raw === '1' || raw === '0') {
          this.decisions.set(key, { allow: raw === '1', exp: Date.now() + this.ttlSec * 1000 });
          return raw === '1';
        }
      } catch { /* a slow or absent cache is a miss */ }
    }
    let allow = false;
    try {
      this.platformCalls += 1;
      const answer = await this.platform.authorize({ organizationId: str(ctx?.orgId) ?? 'default', userId, documentId });
      allow = answer.allow === true;
    } catch {
      return false; // not remembered: the next attempt asks again
    }
    this.decisions.set(key, { allow, exp: Date.now() + this.ttlSec * 1000 });
    if (this.decisions.size > 20_000) {
      const oldest = this.decisions.keys().next().value;
      if (oldest !== undefined) this.decisions.delete(oldest);
    }
    this.kv?.set(`presence:docaccess:${key}`, allow ? '1' : '0', { EX: this.ttlSec }).catch(() => {});
    return allow;
  }
}

let active: DocumentPresenceAccess | null = null;
export function setDocumentPresenceAccess(a: DocumentPresenceAccess | null): void {
  active = a;
}
export function getDocumentPresenceAccess(): DocumentPresenceAccess | null {
  return active;
}

/** NFR #149: `doc-comments:<id>` carries comment bodies (`document-events`). */
export const DOC_COMMENTS_PREFIX = 'doc-comments:';

/** The document a read-gated raw channel names: `presence:doc:<id>` or `doc-comments:<id>`; null when the channel is not one. */
function gatedDocumentChannel(channel: string): { documentId: string | null } | null {
  if (channel.startsWith(`presence:${DOC_PRESENCE_PREFIX}`)) return { documentId: documentOfPresenceChannel(channel) };
  if (channel.startsWith(DOC_COMMENTS_PREFIX)) return { documentId: documentOfPresenceChannel(`${DOC_PRESENCE_PREFIX}${channel.slice(DOC_COMMENTS_PREFIX.length)}`) };
  return null;
}

/** Raw `subscribe` to `presence:doc:<id>` or `doc-comments:<id>`: only after this replica allowed it. Null when not refused. */
export function documentPresenceChannelDenial(ctx: Ctx, channel: string): string | null {
  const gated = active ? gatedDocumentChannel(channel) : null;
  if (!active || !gated) return null;
  if (!gated.documentId) return 'not a document channel';
  return active.allowedSync(ctx, gated.documentId) ? null : 'a document channel is for readers of the document; subscribe through the presence or document-events service';
}

/** Session restore: decide first so the synchronous check sees the answer. */
export async function preauthorizeDocumentPresenceChannel(ctx: Ctx, channel: string): Promise<void> {
  const gated = active ? gatedDocumentChannel(channel) : null;
  if (!active || !gated?.documentId) return;
  try { await active.authorize(ctx, gated.documentId); } catch { /* the sync check refuses */ }
}
