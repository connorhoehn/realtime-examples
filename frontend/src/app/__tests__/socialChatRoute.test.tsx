// Guards WHICH surface /social/chat serves.
//
// The page spent a long time showing "No messages yet" over threads that were
// full, because the route rendered SocialTabContent — whose ChatRoom reads
// `usePosts`, platform-api's social FEED api. Different store, different data,
// no chat history. Nothing about that failure looked like a wiring bug from
// the UI: the panel rendered fine, it was simply asking the wrong backend.
//
// A screenshot cannot catch that regression and neither can a render test that
// only asserts "something mounted". What distinguishes the two surfaces is the
// TRANSPORT they read, so that is what this pins.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const appSrc = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../App.tsx'),
  'utf8',
);

/** The JSX between a route's `path="…"` and its closing `} />`. */
function routeElement(path: string): string {
  const start = appSrc.indexOf(`<Route path="${path}"`);
  expect(start, `route ${path} should exist`).toBeGreaterThan(-1);
  return appSrc.slice(start, appSrc.indexOf('} />', start));
}

describe('/social/chat serves the chat transport', () => {
  it('renders MessagesPage, which reads the conversations index', () => {
    expect(routeElement('/social/chat')).toMatch(/<MessagesPage\b/);
  });

  // The specific regression: SocialTabContent's ChatRoom is posts-backed, so
  // serving it here shows an empty thread over real history.
  it('does not render the posts-backed panel', () => {
    expect(routeElement('/social/chat')).not.toMatch(/<SocialRoute\b/);
  });

  // Every pre-consolidation path still has to land somewhere real — these are
  // in bookmarks and in the hamburger menu.
  // `/social/rooms` was a second chat surface (its own people sidebar and
  // "Select a room to start chatting") that nothing linked to; one chat.
  it.each(['/social', '/social/channels', '/social/dms', '/social/rooms', '/messages'])(
    '%s redirects into the chat surface',
    (path) => {
      expect(routeElement(path)).toMatch(/Navigate to="\/social\/chat"/);
    },
  );
});
