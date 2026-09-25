// photo-channel-access — a photo's live-edit channel is for readers of the photo.
import { checkChannelPermission } from '../src/middleware/authz-middleware';
import {
  PhotoChannelAccess, photoChannelDecision, photoIdOfChannel, preauthorizePhotoChannel, setPhotoChannelAccess,
} from '../src/realtime-fanout/photo-channel-access';

const PHOTO = 'ab'.repeat(32);
const CHANNEL = `photo:${Buffer.from(PHOTO, 'hex').toString('base64url')}`;
const reader = { userId: 'dev-connor', orgId: 'org-1', isAdmin: false, channels: [] as string[] };
const stranger = { ...reader, userId: 'someone-else' };

describe('photo channel access', () => {
  afterEach(() => setPhotoChannelAccess(null));

  it('decodes the 43-char base64url id and rejects anything else', () => {
    expect(CHANNEL.length).toBeLessThanOrEqual(50);
    expect(photoIdOfChannel(CHANNEL)).toBe(PHOTO);
    expect(photoIdOfChannel('photo:short')).toBeNull();
    expect(photoIdOfChannel('doc:x')).toBeNull();
  });

  it('asks the platform once per user and photo, then answers synchronously', async () => {
    const calls: unknown[] = [];
    const access = new PhotoChannelAccess({ authorize: async (b) => { calls.push(b); return { allow: b.userId === 'dev-connor' }; } });
    setPhotoChannelAccess(access);
    expect(photoChannelDecision(reader, CHANNEL)).toMatch(/readers of the photo/);
    expect(await preauthorizePhotoChannel(reader, CHANNEL)).toBe(true);
    expect(await preauthorizePhotoChannel(reader, CHANNEL)).toBe(true);
    expect(await preauthorizePhotoChannel(stranger, CHANNEL)).toBe(false);
    expect(calls).toEqual([
      { organizationId: 'org-1', userId: 'dev-connor', photoId: PHOTO },
      { organizationId: 'org-1', userId: 'someone-else', photoId: PHOTO },
    ]);
    expect(photoChannelDecision(reader, CHANNEL)).toBe('allow');
    expect(checkChannelPermission(reader as any, CHANNEL)).toBe(true);
    expect(() => checkChannelPermission(stranger as any, CHANNEL)).toThrow(/readers of the photo/);
  });

  it('a platform failure refuses and is not remembered', async () => {
    let fail = true;
    setPhotoChannelAccess(new PhotoChannelAccess({ authorize: async () => { if (fail) throw new Error('down'); return { allow: true }; } }));
    expect(await preauthorizePhotoChannel(reader, CHANNEL)).toBe(false);
    fail = false;
    expect(await preauthorizePhotoChannel(reader, CHANNEL)).toBe(true);
  });
});
