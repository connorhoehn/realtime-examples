// DIAGNOSTIC (not a gate): why does a freshly-joined call stutter for
// the first 10-15 seconds — roughly 2s of smooth video, 2s frozen,
// repeating — and then run perfectly?
//
// Operator has reported this three times; the stream-identity fix
// (caching MediaStream by track-id set) reduced churn but did not end
// it. This spec does not assert a fix. It samples, on BOTH sides:
//
//   - decoded frame count per remote <video> (the ground truth for
//     "frozen": currentTime advancing while frames stop decoding)
//   - the srcObject identity + track ids (did the stream get replaced?)
//   - waiting/stalled/emptied/resize events
//   - every WHEP request (did we re-subscribe?)
//
// and prints a timeline so the freezes can be correlated with whatever
// the client did at that moment.

import { test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

const SAMPLE_MS = 250;
const WINDOW_MS = 22_000;

// Runs in the page. Samples every remote <video> and records events.
function installProbe(sampleMs: number) {
  const w = window as unknown as { __probe?: unknown };
  const samples: Array<Record<string, unknown>> = [];
  const events: Array<{ t: number; kind: string; detail: string }> = [];
  const t0 = performance.now();
  const seenStreams = new Map<string, number>();
  const wired = new WeakSet<HTMLVideoElement>();

  for (const kind of ['waiting', 'stalled', 'emptied', 'resize', 'pause', 'playing']) {
    document.addEventListener(
      kind,
      (e) => {
        const el = e.target as HTMLElement;
        if (el?.tagName === 'VIDEO') {
          events.push({ t: Math.round(performance.now() - t0), kind, detail: (el as HTMLVideoElement).dataset.probeId ?? '?' });
        }
      },
      true,
    );
  }

  const timer = setInterval(() => {
    const t = Math.round(performance.now() - t0);
    const vids = Array.from(document.querySelectorAll('video')) as HTMLVideoElement[];
    for (const v of vids) {
      if (!wired.has(v)) {
        wired.add(v);
        v.dataset.probeId = String(wired ? vids.indexOf(v) : 0);
      }
      const ms = v.srcObject as MediaStream | null;
      if (!ms) continue;
      let streamIdx = seenStreams.get(ms.id);
      if (streamIdx === undefined) {
        streamIdx = seenStreams.size;
        seenStreams.set(ms.id, streamIdx);
        events.push({
          t,
          kind: 'srcObject',
          detail: `#${streamIdx} tracks=${ms.getTracks().map((x) => `${x.kind}:${x.id.slice(0, 6)}`).join(',')}`,
        });
      }
      const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
      // Which tile is this? Without the label, local self-view and
      // remote peer are indistinguishable in the output and every
      // conclusion is a coin flip.
      const tile = v.closest('[data-testid="local-tile"]')
        ? 'local'
        : v.closest('[data-testid="remote-tile"]')
          ? 'remote'
          : 'other';
      samples.push({
        t,
        tile,
        stream: streamIdx,
        frames: q ? q.totalVideoFrames : null,
        dropped: q ? q.droppedVideoFrames : null,
        currentTime: Number(v.currentTime.toFixed(2)),
        readyState: v.readyState,
        w: v.videoWidth,
      });
    }
  }, sampleMs);

  w.__probe = { samples, events, stop: () => clearInterval(timer) };
}

test.describe('calls/diag-join-choppiness', () => {
  test.setTimeout(120_000);

  // MEASUREMENT RIG, not a gate — run explicitly with DIAG=1:
  //   DIAG=1 npx playwright test tests/calls/diag-join-choppiness.spec.ts
  // It asserts nothing; it samples decode continuity + inbound-rtp and
  // prints a timeline for correlating join-time freezes (the fixed
  // behavior: loss-triggered PLI rescue in LVS whep.js, commit 0fc7ade —
  // freezes ≤2s, clean by ~16s). In a full suite run its 22s sampling
  // window reads as a "failing"/slow spec and poisons the pass/fail
  // signal, so it is opt-in.
  test.skip(
    !process.env.DIAG,
    'diagnostic measurement rig — set DIAG=1 to run; not a regression gate',
  );

  test('sample decode continuity for 22s after a peer joins', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });

    const whep: Array<{ side: string; t: number; url: string }> = [];
    const startedAt = Date.now();
    for (const [side, handle] of [['hank', pair.a], ['carol', pair.b]] as const) {
      handle.page.on('request', (req) => {
        const u = req.url();
        if (/whep|whip|consume|subscribe/i.test(u)) {
          whep.push({ side, t: Date.now() - startedAt, url: `${req.method()} ${u.replace(/^https?:\/\/[^/]+/, '')}` });
        }
      });
      handle.page.on('console', (msg) => {
        const txt = msg.text();
        if (/\[lvs|producer\.(added|removed)|resub|keyframe|PLI/i.test(txt)) {
          whep.push({ side, t: Date.now() - startedAt, url: `console: ${txt.slice(0, 160)}` });
        }
      });
    }

    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);

      // Capture every RTCPeerConnection so we can read inbound-rtp
      // stats: the decisive question is whether packets keep ARRIVING
      // during a freeze (→ undecodable / missing keyframe) or stop
      // (→ the SFU isn't sending).
      for (const handle of [pair.a, pair.b]) {
        await handle.page.addInitScript(() => {
          const Native = window.RTCPeerConnection;
          const pcs: RTCPeerConnection[] = [];
          (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs = pcs;
          // Subclass rather than a function shim: the app does
          // `instanceof` / prototype work that a plain wrapper breaks.
          class Wrapped extends Native {
            constructor(...args: ConstructorParameters<typeof Native>) {
              super(...args);
              pcs.push(this);
            }
          }
          window.RTCPeerConnection = Wrapped as unknown as typeof RTCPeerConnection;
          (window as unknown as { webkitRTCPeerConnection: unknown }).webkitRTCPeerConnection = Wrapped;
        });
        await handle.page.reload();
      }
      await pair.a.page.waitForTimeout(2_000);
      await pair.b.page.waitForTimeout(2_000);

      await hank.openHangout(pair.b);
      await carol.acceptIncomingCall();

      // Probe both sides the moment the second party is in.
      await pair.a.page.evaluate(installProbe, SAMPLE_MS);
      await pair.b.page.evaluate(installProbe, SAMPLE_MS);
      await hank.waitForRemoteCount(1, 20_000);

      // Poll inbound-rtp from the TEST rather than an in-page timer:
      // an in-page sampler that throws once goes silent and looks like
      // "no data", which is indistinguishable from "nothing happened".
      const rtpLog: string[] = [];
      const prev = new Map<string, Record<string, number>>();
      const pollStart = Date.now();
      while (Date.now() - pollStart < WINDOW_MS) {
        for (const [side, handle] of [['hank', pair.a], ['carol', pair.b]] as const) {
          const rows = await handle.page.evaluate(async () => {
            const w = window as unknown as { __pcs?: RTCPeerConnection[] };
            const out: Array<Record<string, number | string>> = [];
            for (let i = 0; i < (w.__pcs?.length ?? 0); i++) {
              let stats: RTCStatsReport;
              try { stats = await w.__pcs![i].getStats(); } catch { continue; }
              stats.forEach((r: Record<string, unknown>) => {
                // Publisher side: is Chrome throttling its own encoder?
                if (r.type === 'outbound-rtp' && r.kind === 'video') {
                  out.push({
                    id: `pc${i}:OUT`,
                    pkts: (r.packetsSent as number) ?? 0,
                    lost: 0,
                    frames: (r.framesEncoded as number) ?? 0,
                    key: (r.keyFramesEncoded as number) ?? 0,
                    pli: (r.pliCount as number) ?? 0,
                    nack: (r.nackCount as number) ?? 0,
                    bytes: (r.bytesSent as number) ?? 0,
                    frozen: 0,
                    limit: String(r.qualityLimitationReason ?? '-'),
                    retrans: (r.retransmittedPacketsSent as number) ?? 0,
                  });
                  return;
                }
                if (r.type !== 'inbound-rtp' || r.kind !== 'video') return;
                out.push({
                  id: `pc${i}:${r.id}`,
                  pkts: (r.packetsReceived as number) ?? 0,
                  lost: (r.packetsLost as number) ?? 0,
                  frames: (r.framesDecoded as number) ?? 0,
                  key: (r.keyFramesDecoded as number) ?? 0,
                  pli: (r.pliCount as number) ?? 0,
                  nack: (r.nackCount as number) ?? 0,
                  bytes: (r.bytesReceived as number) ?? 0,
                  frozen: Math.round(((r.totalFreezesDuration as number) ?? 0) * 1000),
                });
              });
            }
            return out;
          });
          const t = Date.now() - pollStart;
          for (const row of rows) {
            const key = `${side}:${row.id}`;
            const was = prev.get(key);
            prev.set(key, row as Record<string, number>);
            if (!was) continue;
            rtpLog.push(
              `${t} [${side}] dPkts=${(row.pkts as number) - was.pkts}` +
              ` dLost=${(row.lost as number) - was.lost}` +
              ` dBytes=${(row.bytes as number) - was.bytes}` +
              ` dFrames=${(row.frames as number) - was.frames}` +
              ` dKey=${(row.key as number) - was.key}` +
              ` dPli=${(row.pli as number) - was.pli}` +
              ` dNack=${(row.nack as number) - was.nack}` +
              ` frozenMs=${row.frozen}` +
              (row.limit ? ` limit=${row.limit} dRtx=${(row.retrans as number) - (was.retrans ?? 0)}` : ''),
            );
          }
        }
        await pair.a.page.waitForTimeout(500);
      }

      for (const [side, handle] of [['hank', pair.a], ['carol', pair.b]] as const) {
        const probe = await handle.page.evaluate(() => {
          const p = (window as unknown as { __probe: { samples: Array<Record<string, string | number>>; events: unknown[]; stop: () => void } }).__probe;
          p.stop();
          return { samples: p.samples, events: p.events };
        });

        // Collapse per-stream samples into "frames decoded since last
        // sample" — a run of zeros IS the freeze.
        const perStream = new Map<string, Array<Record<string, number>>>();
        for (const s of probe.samples) {
          const key = `${s.tile}#${s.stream}`;
          const arr = perStream.get(key) ?? [];
          arr.push(s);
          perStream.set(key, arr);
        }
        console.log(`\n===== ${side.toUpperCase()} =====`);
        console.log('events:', JSON.stringify(probe.events, null, 0));
        for (const [stream, arr] of perStream) {
          const deltas: string[] = [];
          for (let i = 1; i < arr.length; i++) {
            const d = Number(arr[i].frames ?? 0) - Number(arr[i - 1].frames ?? 0);
            deltas.push(`${arr[i].t}:${d}`);
          }
          console.log(`${stream} frameDeltas ${deltas.join(' ')}`);
        }
      }
      console.log('\n===== INBOUND RTP (video) =====');
      for (const line of rtpLog) console.log(line);

      console.log('\n===== NETWORK / CONSOLE =====');
      for (const r of whep) console.log(`${r.t}ms [${r.side}] ${r.url}`);
    } finally {
      await pair.disposeAll();
    }
  });
});
