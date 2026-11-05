// Share-link path matching, kept apart from SharedRecordingPage so App can make
// the share-link decision without loading the page (and its video player) into
// the entry chunk.

/** The path a minted `shareUrl` points at. Kept next to the matcher below. */
export const SHARE_PATH_PREFIX = '/recordings/share/';

/**
 * The share token in `pathname`, or null when this is not a share URL.
 *
 * Exported because `App` has to make this decision before the router exists —
 * see the header. A trailing slash or an empty token is not a share link; it
 * falls through to the normal routes, which is where `/recordings` belongs.
 */
export function shareTokenFromPath(pathname: string): string | null {
  if (!pathname.startsWith(SHARE_PATH_PREFIX)) return null;
  const rest = pathname.slice(SHARE_PATH_PREFIX.length).split('/')[0];
  return rest ? decodeURIComponent(rest) : null;
}
