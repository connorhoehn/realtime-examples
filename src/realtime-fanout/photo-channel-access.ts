// photo-channel-access.ts — who may hear a photo's live edits (media photo editor).
//
// platform-api publishes `photo:edit_kept` on `photo:<base64url sha256>` when
// a Keep or Restore lands (docs/design/media-photo-editor/PLAN.md, lane E2).
// A socket may subscribe only when platform-api says its user may read the
// photo — the same rule its `/api/media/edits/:fileId` routes apply — asked
// through the service-signed `/internal/pipeline-access/authorize` route
// with `{ photoId }`. Decisions are cached per (user, photo) here and in the
// cache Redis, so a second tab or replica does not ask again; a platform
// failure refuses and is not remembered.

import type { RunMetaKv } from '../pipeline-bridge/run-access';

type Ctx = { userId?: unknown; orgId?: unknown; isAdmin?: unknown } | null | undefined;

export const PHOTO_CHANNEL_PREFIX = 'photo:';

export interface PlatformPhotoAccess {
  authorize(body: { organizationId: string; userId: string; photoId: string }): Promise<{ allow: boolean; reason?: string }>;
}

/** The catalog fileId (64 hex) a `photo:<base64url>` channel names, or null. */
export function photoIdOfChannel(channel: string): string | null {
  if (!channel.startsWith(PHOTO_CHANNEL_PREFIX)) return null;
  const key = channel.slice(PHOTO_CHANNEL_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return null;
  const hex = Buffer.from(key, 'base64url').toString('hex');
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

export class PhotoChannelAccess {
  private readonly decisions = new Map<string, { allow: boolean; exp: number }>();
  platformCalls = 0;

  constructor(
    private readonly platform: PlatformPhotoAccess,
    private readonly kv: RunMetaKv | null = null,
    private readonly ttlSec = 60,
  ) {}

  allowedSync(ctx: Ctx, photoId: string): boolean {
    if (ctx?.isAdmin === true && process.env.SKIP_AUTH !== 'true') return true;
    const userId = str(ctx?.userId);
    if (!userId) return false;
    const d = this.decisions.get(`${userId}|${photoId}`);
    return !!d && d.allow && d.exp > Date.now();
  }

  async authorize(ctx: Ctx, photoId: string): Promise<boolean> {
    if (ctx?.isAdmin === true && process.env.SKIP_AUTH !== 'true') return true;
    const userId = str(ctx?.userId);
    if (!userId) return false;
    const key = `${userId}|${photoId}`;
    const local = this.decisions.get(key);
    if (local && local.exp > Date.now()) return local.allow;
    if (this.kv && this.kv.isReady !== false) {
      try {
        const raw = await this.kv.get(`photo:access:${key}`);
        if (raw === '1' || raw === '0') {
          this.decisions.set(key, { allow: raw === '1', exp: Date.now() + this.ttlSec * 1000 });
          return raw === '1';
        }
      } catch { /* a slow or absent cache is a miss */ }
    }
    let allow = false;
    try {
      this.platformCalls += 1;
      const answer = await this.platform.authorize({ organizationId: str(ctx?.orgId) ?? 'default', userId, photoId });
      allow = answer.allow === true;
    } catch {
      return false;
    }
    this.decisions.set(key, { allow, exp: Date.now() + this.ttlSec * 1000 });
    if (this.decisions.size > 20_000) {
      const oldest = this.decisions.keys().next().value;
      if (oldest !== undefined) this.decisions.delete(oldest);
    }
    this.kv?.set(`photo:access:${key}`, allow ? '1' : '0', { EX: this.ttlSec }).catch(() => {});
    return allow;
  }
}

let active: PhotoChannelAccess | null = null;
export function setPhotoChannelAccess(a: PhotoChannelAccess | null): void { active = a; }
export function getPhotoChannelAccess(): PhotoChannelAccess | null { return active; }

/**
 * Synchronous check for `checkChannelPermission`: null = not a photo
 * channel; 'allow' = this replica already allowed it; otherwise the refusal.
 */
export function photoChannelDecision(ctx: Ctx, channel: string): 'allow' | string | null {
  if (!channel.startsWith(PHOTO_CHANNEL_PREFIX)) return null;
  const photoId = photoIdOfChannel(channel);
  if (!photoId) return 'not a photo channel';
  if (!active) return 'photo channels are unavailable (no platform access check wired)';
  return active.allowedSync(ctx, photoId) ? 'allow' : 'a photo channel is for readers of the photo';
}

/** Raw subscribe and session restore: decide first so the synchronous check sees the answer. */
export async function preauthorizePhotoChannel(ctx: Ctx, channel: string): Promise<boolean> {
  const photoId = photoIdOfChannel(channel);
  if (!active || !photoId) return false;
  return active.authorize(ctx, photoId);
}
