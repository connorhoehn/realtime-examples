// captionChannel — the WS channel captions ride on for a given LVS
// channelArn. MUST stay in lockstep with captionWsChannel() in
// src/caption-relay.ts: `captions:<sha1(arn) hex [:24]>`. Hashed because
// the subscribe service caps channel names at 50 chars (alnum/-/_/:)
// and a raw arn is 62 chars with a slash.

export async function captionWsChannel(channelArn: string): Promise<string> {
  const data = new TextEncoder().encode(channelArn);
  const digest = await crypto.subtle.digest('SHA-1', data);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `captions:${hex.slice(0, 24)}`;
}
