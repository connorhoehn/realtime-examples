import { describe, expect, it, vi } from 'vitest';
import { createDmGroupRequest } from '../useConversations';

const json = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe('createDmGroupRequest (POST /api/chat/dm-groups)', () => {
  it('posts the members with the bearer token and answers the channel', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(201, { channel: 'chat:dmg:abc', members: ['a', 'b', 'c'] }));
    const created = await createDmGroupRequest({ base: 'http://gw:8080', idToken: 'tok', members: ['a', 'b', 'c'], fetchImpl });
    expect(created).toEqual({ channel: 'chat:dmg:abc', members: ['a', 'b', 'c'] });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://gw:8080/api/chat/dm-groups');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ members: ['a', 'b', 'c'] });
  });

  it('sends no Authorization header without a token', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(200, { channel: 'chat:dm:a:b', members: ['a', 'b'] }));
    await createDmGroupRequest({ base: 'http://gw', idToken: null, members: ['a', 'b'], fetchImpl });
    expect(fetchImpl.mock.calls[0][1].headers).not.toHaveProperty('Authorization');
  });

  it('throws the gateway\'s message on a refusal', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(400, { error: { code: 'BAD_REQUEST', message: 'a group has at most 50 members' } }));
    await expect(createDmGroupRequest({ base: 'http://gw', idToken: 't', members: ['a'], fetchImpl }))
      .rejects.toThrow('a group has at most 50 members');
  });

  it('throws on a success that does not name a channel', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(200, {}));
    await expect(createDmGroupRequest({ base: 'http://gw', idToken: 't', members: ['a', 'b'], fetchImpl }))
      .rejects.toThrow('The gateway refused (200)');
  });
});
