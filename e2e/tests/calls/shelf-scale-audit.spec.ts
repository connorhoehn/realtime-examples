// e2e/tests/calls/shelf-scale-audit.spec.ts
//
// Lane C of CHAT-CALL-SHELF-AUDIT-GOAL.md — "it scales" — measured on the local
// Tilt stack. These are measurements, not regression gates: each test writes
// its numbers to docs/design/document-calls/audit/<id>/ and asserts the goal's
// threshold. Opt-in (SHELF_AUDIT=1) so the calls/ baseline does not grow a
// 5-minute idle test.
//
//   C1  7 people on the shelf at 1280×720: CallTileRow's overflow contract
//       (`+N` tile), the control row does not wrap into the tiles, "7 people";
//       worker CPU with 7.
//   C2  4 people docked idle 5 min: gateway frames per client per minute,
//       `call.status` count, no send-admission refusals.
//   C4  same idle window: HangoutShelfDock renders/s and tile renders (a React
//       commit hook injected before the app loads — no app code), long tasks
//       (PerformanceObserver), `lvs_mediasoup_worker_cpu_pct`.
//   C5  20 conversation switches on a call: the hangout domain's dock targets
//       (DEV `window.__hangoutDockDebug`) stay ≤ 2; the shelf only on the
//       call's conversation.
//   C6  join smoothness on the shelf: first remote frame ≤ 2 s after
//       `accepted`, no decode gap > 500 ms in the first 10 s (inbound-rtp
//       framesDecoded every 250 ms).
//
// Run: SHELF_AUDIT=1 npx playwright test tests/calls/shelf-scale-audit -g C2

import { expect, test, type Page } from '@playwright/test';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createUser, type UserHandle } from '../../fixtures';
import { resetSharedLobby } from '../../fixtures/userContext';
import { GatewayFrameRecorder } from '../../helpers/gatewayFrames';
import { Hangout } from '../../page-objects';
import { SfuVerifier } from '../../verifiers';

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';
const AUDIT = path.resolve(__dirname, '../../../docs/design/document-calls/audit');
const SFU = 'http://localhost:3901';

function save(id: string, name: string, data: unknown): void {
  fs.mkdirSync(path.join(AUDIT, id), { recursive: true });
  fs.writeFileSync(path.join(AUDIT, id, name), typeof data === 'string' ? data : JSON.stringify(data, null, 1));
}

/**
 * Before the app loads: a React commit hook (the DevTools global hook, which
 * React Refresh chains onto) counting commits in which HangoutShelfDock or a
 * dock tile (`testId` call-tile-*) actually rendered — DevTools' own
 * didFiberRender rule (PerformedWork on the committed fiber; a bailed-out
 * subtree is skipped); a long-task observer; every RTCPeerConnection.
 */
function instrument(): void {
  const w = window as unknown as Record<string, unknown>;
  const renders: Array<[number, string]> = [];
  w.__renders = renders;
  const PERFORMED = 1;
  const kindOf = (f: any): string | null => {
    const t = f.type;
    if (!t || typeof t === 'string') return null;
    // A memo() component's fiber carries the memo object (MemoComponent) or,
    // on React's simple-memo path, the inner function itself.
    const fn = typeof t === 'function' ? t : typeof t.type === 'function' ? t.type : null;
    const name = fn ? (fn.displayName || fn.name) : null;
    // esbuild renames the memo()'d named function expression (HangoutShelfDock2).
    if (name && /^HangoutShelfDock\d*$/.test(name)) return 'HangoutShelfDock';
    const tid = f.memoizedProps?.testId;
    if (typeof t === 'function' && typeof tid === 'string' && /^call-tile-/.test(tid)) return `tile:${tid}`;
    return null;
  };
  const collect = (root: any) => {
    const cur = root.current;
    const out: string[] = [];
    const stack: Array<[any, any]> = [[cur, cur.alternate]];
    while (stack.length) {
      const [n, p] = stack.pop()!;
      if (n.type && typeof n.type !== 'string' && (!p || (n.flags & PERFORMED) === PERFORMED)) {
        const fn = typeof n.type === 'function' ? n.type : typeof n.type.type === 'function' ? n.type.type : typeof n.type.render === 'function' ? n.type.render : null;
        const nm = fn ? (fn.displayName || fn.name || '(anon)') : `(tag ${n.tag})`;
        allNames.set(nm, (allNames.get(nm) ?? 0) + 1);
      }
      const k = kindOf(n);
      if (k && (!p || (n.flags & PERFORMED) === PERFORMED)) {
        out.push(k);
        // Which props changed for the shelf's render — the reason it rendered.
        if (k === 'HangoutShelfDock' && p) {
          const a = p.memoizedProps ?? {};
          const b = n.memoizedProps ?? {};
          const changed = Object.keys(b).filter((key) => a[key] !== b[key]);
          out.push(`why:${changed.sort().join(',') || '(state/context)'}`);
        }
      }
      if (p && n.child === p.child) continue;
      for (let c = n.child; c; c = c.sibling) stack.push([c, p ? c.alternate : null]);
    }
    return out;
  };
  const allNames = new Map<string, number>();
  w.__allNames = allNames;
  const renderers = new Map<number, unknown>();
  (w as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers,
    supportsFiber: true,
    isDisabled: false,
    inject(r: unknown) { const id = renderers.size + 1; renderers.set(id, r); return id; },
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_id: number, root: unknown) {
      try {
        const t = performance.now();
        for (const k of collect(root)) renders.push([t, k]);
      } catch (e) { w.__renderErr = String(e); }
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
  };
  const longTasks: Array<[number, number]> = [];
  w.__longTasks = longTasks;
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push([e.startTime, e.duration]); })
      .observe({ type: 'longtask', buffered: true });
  } catch { /* unsupported */ }
  const pcs: RTCPeerConnection[] = [];
  w.__pcs = pcs;
  const Orig = window.RTCPeerConnection;
  const Patched = function (this: RTCPeerConnection, ...args: ConstructorParameters<typeof RTCPeerConnection>) {
    const pc = new Orig(...args);
    pcs.push(pc);
    return pc;
  } as unknown as typeof RTCPeerConnection;
  Patched.prototype = Orig.prototype;
  Object.setPrototypeOf(Patched, Orig);
  window.RTCPeerConnection = Patched;
}

async function makeUsers(browser: import('@playwright/test').Browser, names: string[], viewport?: { width: number; height: number }, silent = false, knownIdentity = false): Promise<UserHandle[]> {
  await resetSharedLobby();
  const users: UserHandle[] = [];
  for (const as of names) {
    // `silent`: the fake microphone's sine at 0 Hz — a live audio track that
    // carries silence, i.e. people on the call who are not talking.
    const u = await createUser(browser, { as, knownIdentity, ...(silent ? { camera: { audioFrequencyHz: 0 } } : {}) });
    await u.context.addInitScript(instrument);
    if (viewport) await u.page.setViewportSize(viewport);
    users.push(u);
  }
  return users;
}

async function openConversation(users: UserHandle[]): Promise<void> {
  for (const me of users) {
    const others = users.filter((u) => u !== me).map((u) => u.userId).join(',');
    await me.page.goto(`/social/chat/dm/${others}?as=${me.asParam}`);
  }
  for (const u of users) await u.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 30_000 });
}

/** Remote people in the shelf's tile row, counting those behind a `+N` tile. */
async function remoteTileCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const row = document.querySelector('[data-testid="call-dock-tiles"] [data-variant="dock"]');
    const n = Number(row?.getAttribute('data-tile-count') ?? NaN);
    return Number.isFinite(n) ? n - (row?.querySelector('[data-is-local="true"]') ? 1 : 0) : -1;
  });
}

/** Remote tiles actually drawn (a `+N` tile's people are not). */
async function drawnRemoteTiles(page: Page): Promise<number> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="call-dock-tiles"] [data-testid^="call-tile-"]'))
      .filter((e) => {
        const id = e.getAttribute('data-testid') ?? '';
        return id !== 'call-tile-row' && !/-ring$|-audio-sink$|-media-sink$|-reconnecting$|-overflow$/.test(id) && e.getAttribute('data-is-local') !== 'true';
      }).length,
  );
}

async function startShelfCall(caller: UserHandle, callees: UserHandle[], expectTiles?: number): Promise<void> {
  await caller.page.getByTestId('dm-thread-video-call').click();
  for (const c of callees) await new Hangout(c.page).acceptIncomingCall();
  const all = [caller, ...callees];
  for (const u of all) await u.page.locator(SHELF).waitFor({ state: 'attached', timeout: 20_000 });
  const n = expectTiles ?? all.length - 1;
  for (const u of all) await expect.poll(() => remoteTileCount(u.page), { timeout: 45_000 }).toBeGreaterThanOrEqual(n);
}

async function leaveAll(users: UserHandle[]): Promise<void> {
  for (const u of users) {
    await u.page.getByTestId('call-dock-leave').click({ timeout: 3_000 }).catch(() => {});
    const confirm = u.page.getByTestId('call-dock-leave-confirm-leave');
    if (await confirm.isVisible({ timeout: 800 }).catch(() => false)) await confirm.click().catch(() => {});
  }
  for (const u of users) await new Hangout(u.page).hangUp().catch(() => {});
  for (const u of users) await u.dispose();
}

async function metrics(): Promise<{ cpuPct: number; cpuSeconds: number; activeSessions: number }> {
  const txt = await (await fetch(`${SFU}/api/metrics`, { headers: { Authorization: 'Bearer admin' } })).text();
  const read = (name: string) => Number(new RegExp(`^${name}\\{[^}]*\\} ([0-9.eE+-]+)`, 'm').exec(txt)?.[1] ?? NaN);
  return { cpuPct: read('lvs_mediasoup_worker_cpu_pct'), cpuSeconds: read('lvs_mediasoup_worker_cpu_seconds_total'), activeSessions: read('lvs_active_sessions') };
}

/** `ps` %CPU of the SFU node process and its mediasoup workers. */
function psCpu(): { node: number; workers: number[] } {
  try {
    const pid = execSync('lsof -nP -iTCP:3901 -sTCP:LISTEN -t').toString().trim().split('\n')[0];
    const node = Number(execSync(`ps -o %cpu= -p ${pid}`).toString().trim());
    const kids = execSync(`pgrep -P ${pid}`).toString().trim().split('\n').filter(Boolean);
    return { node, workers: kids.map((k) => Number(execSync(`ps -o %cpu= -p ${k}`).toString().trim())) };
  } catch { return { node: NaN, workers: [] }; }
}

async function sampleCpu(ms: number, every = 10_000): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    out.push({ t: Date.now(), ...(await metrics()), ps: psCpu() });
    await new Promise((r) => setTimeout(r, Math.min(every, Math.max(0, end - Date.now()))));
  }
  out.push({ t: Date.now(), ...(await metrics()), ps: psCpu() });
  return out;
}

function cpuSummary(samples: Array<Record<string, unknown>>) {
  const pct = samples.map((s) => s.cpuPct as number).filter((n) => Number.isFinite(n));
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const secs = ((last.cpuSeconds as number) - (first.cpuSeconds as number));
  const wall = ((last.t as number) - (first.t as number)) / 1000;
  return {
    lvs_mediasoup_worker_cpu_pct: { min: Math.min(...pct), max: Math.max(...pct), mean: +(pct.reduce((a, b) => a + b, 0) / pct.length).toFixed(2) },
    workerCpuFromSecondsTotalPct: +((secs / wall) * 100).toFixed(2),
    wallSeconds: +wall.toFixed(1),
    psWorkers: samples.map((s) => (s.ps as { workers: number[] }).workers),
    psNode: samples.map((s) => (s.ps as { node: number }).node),
  };
}

async function sfuStats(): Promise<unknown> {
  const s = (await (await fetch(`${SFU}/api/stats`, { headers: { Authorization: 'Bearer admin' } })).json()) as Record<string, any>;
  return { rooms: s.rooms, transports: { webRtcTransports: s.transports?.webRtcTransports, producers: s.transports?.producers, consumers: s.transports?.consumers } };
}

async function pageClock(page: Page): Promise<number> {
  return page.evaluate(() => performance.timeOrigin + performance.now());
}

test.describe('calls/shelf-scale-audit', () => {
  test.skip(!process.env.SHELF_AUDIT, 'lane C measurements — SHELF_AUDIT=1');

  test('C1: seven people on the shelf at 1280×720 — +N overflow, control row intact, "7 people"; worker CPU with 7', async ({ browser }) => {
    test.setTimeout(600_000);
    const names = ['hank', 'alice', 'bob', 'carol', 'dave', 'eve', 'frank'];
    // The shared dev identities (dev-hank…): seven per-run ids make a DM
    // channel name over 100 characters, which the app refuses as a group too
    // large to deliver (dmChannel.ts MAX_LEN).
    const users = await makeUsers(browser, names, { width: 1280, height: 720 }, true, true);
    const [hank, ...rest] = users as [UserHandle, ...UserHandle[]];
    try {
      await openConversation(users);
      await startShelfCall(hank, rest);
      await expect(hank.page.getByTestId('call-dock-meta')).toContainText('7 people', { timeout: 20_000 });
      await hank.page.waitForTimeout(8_000);
      const layout = await hank.page.evaluate(() => {
        const r = (el: Element | null) => (el ? el.getBoundingClientRect().toJSON() as DOMRect : null);
        const dock = document.querySelector('[data-testid="call-dock"]');
        const row = dock?.querySelector('[data-variant="dock"]') ?? null;
        const tiles = row ? Array.from(row.children).map((c) => ({ testid: c.getAttribute('data-testid'), rect: r(c), text: (c as HTMLElement).innerText.trim().slice(0, 40) })) : [];
        const controls = Array.from(dock?.querySelectorAll('button') ?? [])
          .filter((b) => !b.closest('[data-variant="dock"]'))
          .map((b) => ({ testid: b.getAttribute('data-testid'), label: b.getAttribute('aria-label') ?? (b as HTMLElement).innerText.trim(), rect: r(b) }));
        return {
          viewport: { w: innerWidth, h: innerHeight },
          dock: r(dock),
          dockPhase: dock?.getAttribute('data-phase') ?? null,
          meta: (document.querySelector('[data-testid="call-dock-meta"]') as HTMLElement | null)?.innerText ?? null,
          row: r(row),
          rowTileCount: row?.getAttribute('data-tile-count') ?? null,
          rowScroll: row ? { scrollWidth: (row as HTMLElement).scrollWidth, clientWidth: (row as HTMLElement).clientWidth, overflowX: getComputedStyle(row).overflowX } : null,
          tiles,
          controls,
          composer: r(document.querySelector('[data-testid="chat-panel-composer-slot"]')),
        };
      });
      const rowTop = layout.row!.top;
      const overlapping = layout.controls.filter((c) => c.rect && c.rect.bottom > rowTop + 0.5 && c.rect.top < layout.row!.bottom);
      const offDock = layout.controls.filter((c) => c.rect && c.rect.width > 0 && (c.rect.right > layout.dock!.right + 0.5 || c.rect.left < layout.dock!.left - 0.5));
      const overflowTile = layout.tiles.find((t) => t.testid?.endsWith('-overflow')) ?? null;
      const leave = layout.controls.find((c) => c.testid === 'call-dock-leave');
      const leaveHit = await hank.page.evaluate((rect) => {
        if (!rect) return false;
        const el = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return !!el?.closest('[data-testid="call-dock-leave"]');
      }, leave?.rect ?? null);
      await hank.page.screenshot({ path: path.join(AUDIT, 'C1', 'c1-hank-7-people-1280.png') });
      // Every member sees the other six (the row stays within the contract on each).
      const perClient = [];
      for (const u of users) {
        perClient.push({ as: u.as, meta: await u.page.getByTestId('call-dock-meta').innerText(), remotePeople: await remoteTileCount(u.page), drawnRemoteTiles: await drawnRemoteTiles(u.page), overflow: await u.page.locator('[data-testid$="-overflow"]').innerText().catch(() => null) });
      }
      const sfu = new SfuVerifier();
      const ch = await sfu.channelForLobby(`dm:${users.map((u) => u.userId).sort().join(':')}`);
      const media = ch ? await sfu.channelMedia(ch.arn) : null;
      // Worker CPU with seven people on the call, 60 s.
      const cpu = await sampleCpu(60_000, 5_000);
      const result = {
        what: 'C1 — 7-member group DM (hank + 6 contexts), hank at 1280×720, all docked on the shelf',
        at: new Date().toISOString(),
        layout,
        overflowTile,
        controlsOverlappingTileRow: overlapping,
        controlsOutsideDock: offDock,
        leaveHitTestable: leaveHit,
        perClient,
        sfu: media ? { producers: media.producers.length, consumers: media.consumers.length, transports: media.transports.length, consumerLayers: media.consumers.filter((c) => c.kind === 'video').map((c) => c.currentLayers) } : null,
        sfuStats: await sfuStats(),
        workerCpu7People: { summary: cpuSummary(cpu), samples: cpu },
      };
      save('C1', 'c1-log.json', result);
      expect(layout.meta).toContain('7 people');
      expect(Number(layout.rowTileCount)).toBe(7);
      expect(overflowTile, 'a +N tile (collapse) or a scrolling row').not.toBeNull();
      expect(overlapping).toEqual([]);
      expect(offDock).toEqual([]);
      expect(leaveHit).toBe(true);
    } finally {
      await leaveAll(users);
    }
  });

  test('C2+C4: four people docked idle for 5 minutes — wire cost, renders, long tasks, worker CPU', async ({ browser }) => {
    test.setTimeout(900_000);
    const IDLE_MS = Number(process.env.C2_IDLE_MS ?? 300_000);
    // Idle = on the call, not talking (C2_TONE=1 keeps the fixture's 440 Hz tone on every mic: four people talking at once).
    const talking = !!process.env.C2_TONE;
    const users = await makeUsers(browser, ['hank', 'carol', 'bob', 'alice'], { width: 1280, height: 720 }, !talking);
    const [hank, ...rest] = users as [UserHandle, ...UserHandle[]];
    try {
      // Attached before the conversation loads, so every socket's URL is on
      // record and only the gateway's (:18080) frames count — a socket that
      // predates attach() (Vite's HMR socket) would otherwise be kept.
      const recs = await Promise.all(users.map((u) => GatewayFrameRecorder.attach(u.context, u.page)));
      await openConversation(users);
      await startShelfCall(hank, rest);
      for (const u of users) await expect(u.page.getByTestId('call-dock-meta')).toContainText('4 people', { timeout: 20_000 });
      // Let joins, layer selection and presence settle before the idle window.
      await hank.page.waitForTimeout(20_000);
      const t0 = Date.now();
      const p0 = await Promise.all(users.map((u) => pageClock(u.page)));
      const cpuP = sampleCpu(IDLE_MS, 10_000);
      await hank.page.waitForTimeout(IDLE_MS);
      const cpu = await cpuP;
      const t1 = Date.now();
      const minutes = (t1 - t0) / 60_000;
      const p1 = await Promise.all(users.map((u) => pageClock(u.page)));

      const clients = [];
      for (let i = 0; i < users.length; i++) {
        const u = users[i]!;
        const inWin = recs[i]!.frames.filter((f) => f.t >= t0 && f.t <= t1);
        const byKey: Record<string, number> = {};
        for (const f of inWin) byKey[`${f.dir} ${f.key}`] = (byKey[`${f.dir} ${f.key}`] ?? 0) + 1;
        const perMinute: number[] = [];
        for (let m = 0; m < Math.floor(minutes); m++) perMinute.push(inWin.filter((f) => f.t >= t0 + m * 60_000 && f.t < t0 + (m + 1) * 60_000).length);
        const refusals = inWin.filter((f) => f.dir === 'recv' && (f.frame.type === 'error' || /error/i.test(f.key)));
        const pageT0 = p0[i]!;
        const pageT1 = p1[i]!;
        const inst = await u.page.evaluate(({ a, b }) => {
          const w = window as unknown as { __renders: Array<[number, string]>; __longTasks: Array<[number, number]>; __renderErr?: string };
          const o = performance.timeOrigin;
          const renders = w.__renders.filter(([t]) => t + o >= a && t + o <= b);
          const counts: Record<string, number> = {};
          for (const [, k] of renders) counts[k] = (counts[k] ?? 0) + 1;
          const lt = w.__longTasks.filter(([t]) => t + o >= a && t + o <= b);
          const all = (window as unknown as { __allNames: Map<string, number> }).__allNames;
          const topRendered = Array.from(all.entries()).sort((x, y) => y[1] - x[1]).slice(0, 40);
          all.clear();
          return { topRendered, counts, longTasks: lt.map(([t, d]) => ({ atMs: Math.round(t + o - a), durMs: Math.round(d) })), renderErr: w.__renderErr ?? null, totalRenderRecords: w.__renders.length };
        }, { a: pageT0, b: pageT1 });
        const shelfRenders = inst.counts.HangoutShelfDock ?? 0;
        const tileRenders = Object.entries(inst.counts).filter(([k]) => k.startsWith('tile:')).reduce((n, [, v]) => n + v, 0);
        clients.push({
          as: u.as,
          frames: { total: inWin.length, perMinute, perClientPerMinute: +(inWin.length / minutes).toFixed(2), sentPerMinute: +(inWin.filter((f) => f.dir === 'sent').length / minutes).toFixed(2), byKey },
          callStatus: { count: inWin.filter((f) => f.key === 'call.status').length, perMinute: +(inWin.filter((f) => f.key === 'call.status').length / minutes).toFixed(2) },
          admissionRefusals: refusals.map((f) => f.frame),
          renders: { HangoutShelfDock: shelfRenders, perSecond: +(shelfRenders / ((pageT1 - pageT0) / 1000)).toFixed(3), tileRenders, byTile: Object.fromEntries(Object.entries(inst.counts).filter(([k]) => k.startsWith('tile:'))), changedProps: Object.fromEntries(Object.entries(inst.counts).filter(([k]) => k.startsWith('why:')).map(([k, v]) => [k.slice(4), v])), renderHookError: inst.renderErr, hookRecords: inst.totalRenderRecords, topRenderedComponentsWholeSession: inst.topRendered },
          longTasks: { count: inst.longTasks.length, perMinute: +(inst.longTasks.length / minutes).toFixed(2), list: inst.longTasks },
          meta: await u.page.getByTestId('call-dock-meta').innerText(),
          chrome: await u.page.locator('[data-testid="hangout-overlay"]').getAttribute('data-chrome'),
        });
      }
      await hank.page.screenshot({ path: path.join(AUDIT, 'C2', talking ? 'c2-hank-talking-end.png' : 'c2-hank-idle-end.png') });
      const base = { what: `4-member group DM (hank rings carol, bob, alice), all docked on the shelf at 1280×720, ${talking ? 'every mic carrying the fixture\'s 440 Hz tone (all four talking)' : 'idle: microphones live but silent'}`, talking, at: new Date().toISOString(), idleSeconds: +((t1 - t0) / 1000).toFixed(1), minutes: +minutes.toFixed(3) };
      save('C2', talking ? 'c2-talking-log.json' : 'c2-log.json', { ...base, clients: clients.map((c) => ({ as: c.as, frames: c.frames, callStatus: c.callStatus, admissionRefusals: c.admissionRefusals, meta: c.meta, chrome: c.chrome })) });
      save('C4', talking ? 'c4-talking-log.json' : 'c4-log.json', {
        ...base,
        method: 'renders: React DevTools global hook injected by addInitScript; a component counts once per commit in which its committed fiber has PerformedWork (DevTools didFiberRender), bailed-out subtrees skipped. long tasks: PerformanceObserver("longtask"). CPU: /api/metrics every 10 s + ps.',
        clients: clients.map((c) => ({ as: c.as, renders: c.renders, longTasks: c.longTasks })),
        workerCpu4People: { summary: cpuSummary(cpu), samples: cpu },
        sfuStats: await sfuStats(),
      });
      for (const c of clients) {
        expect.soft(c.frames.perClientPerMinute, `${c.as} frames/min`).toBeLessThanOrEqual(10);
        expect.soft(c.callStatus.count / minutes, `${c.as} call.status/min`).toBeLessThanOrEqual(6);
        expect.soft(c.admissionRefusals, `${c.as} refusals`).toEqual([]);
        expect.soft(c.renders.perSecond, `${c.as} HangoutShelfDock renders/s`).toBeLessThanOrEqual(2);
        expect.soft(c.longTasks.perMinute, `${c.as} long tasks/min`).toBeLessThanOrEqual(1);
      }
      for (const r of recs) await r.detach();
    } finally {
      await leaveAll(users);
    }
  });

  test('C5: twenty conversation switches on a call — dock targets ≤ 2, the shelf only on the call\'s conversation', async ({ browser }) => {
    test.setTimeout(600_000);
    const users = await makeUsers(browser, ['hank', 'carol'], { width: 1280, height: 720 });
    const [hank, carol] = users as [UserHandle, UserHandle];
    const nonce = Date.now().toString(36);
    // Other conversations for hank: DMs with fresh dev identities, each given a message so it is in the rail (the rail lists the newest DMs), plus the org's channels.
    const peers = Array.from({ length: 14 }, (_, i) => `dev-e2e-c5p${i}-${nonce}`);
    const lobbyWith = (id: string) => `dm:${[hank.userId, id].sort().join(':')}`;
    try {
      for (const p of peers) {
        await hank.page.goto(`/social/chat/dm/${p}?as=${hank.asParam}`);
        const input = hank.page.getByTestId('chat-panel').locator('[contenteditable="true"]').first();
        await input.waitFor({ timeout: 20_000 });
        await input.click();
        await input.pressSequentially(`c5 ${p.slice(-8)}`);
        await input.press('Enter');
        await hank.page.waitForTimeout(300);
      }
      await carol.page.goto(`/social/chat/dm/${hank.userId}?as=${carol.asParam}`);
      await hank.page.goto(`/social/chat/dm/${carol.userId}?as=${hank.asParam}`);
      await hank.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
      // A message first, as in A3: a DM whose only message is the call card
      // is not in the conversations index, so it leaves the rail once you
      // open another conversation (recorded in the C5 evidence).
      const input = hank.page.getByTestId('chat-panel').locator('[contenteditable="true"]').first();
      await input.click();
      await input.pressSequentially(`c5 call ${nonce}`);
      await input.press('Enter');
      await hank.page.waitForTimeout(500);
      await carol.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
      await startShelfCall(hank, [carol]);
      const callLobby = lobbyWith(carol.userId);
      const callTid = `dm-rail-list-row-menu-chat:${callLobby}`;
      const readDock = () => hank.page.evaluate(() => {
        const d = (window as unknown as { __hangoutDockDebug?: { dockTargets: Array<{ id: string }>; activeDockId: string | null } }).__hangoutDockDebug;
        const overlay = document.querySelector('[data-testid="hangout-overlay"]');
        // What call UI is on screen: the overlay's chrome, and any call
        // widget/controls visible (the floating chrome carries no data-chrome).
        const callUi = Array.from(document.querySelectorAll('[data-testid]'))
          .map((e) => e.getAttribute('data-testid') ?? '')
          .filter((t) => /^(hangout-overlay|call-widget|expandable-call-widget|call-dock|hangout-hangup|call-controls)$/.test(t));
        return { targets: d?.dockTargets.map((t) => t.id) ?? null, active: d?.activeDockId ?? null, chrome: overlay ? overlay.getAttribute('data-chrome') ?? 'floating' : null, callUi: Array.from(new Set(callUi)), path: location.pathname + location.search };
      });
      // Every conversation the rail offers (its DM rows and channel rows), by
      // the row menu's testid, which carries the conversation's channel.
      const railIds = () => hank.page.evaluate(() => Array.from(document.querySelectorAll('[data-testid*="-row-menu-"]'))
        .map((e) => e.getAttribute('data-testid') ?? '')
        .filter((t) => !t.includes('-row-menu-trigger-')));
      // The rail folds each section after eight rows behind "Show N more".
      const expandRail = async () => {
        for (let i = 0; i < 6; i++) {
          const more = hank.page.getByTestId('conversation-show-more');
          if (!(await more.count())) return;
          await more.first().click();
          await hank.page.waitForTimeout(200);
        }
      };
      await expandRail();
      const railBefore = await railIds();
      // Anything the rail still does not list is reached the other in-app
      // way, "Find a chat".
      const seededTids = peers.map((p) => `dm-rail-list-row-menu-chat:${lobbyWith(p)}`);
      const others = [...railBefore.filter((t) => t !== callTid), ...seededTids.filter((t) => !railBefore.includes(t))].slice(0, 19);
      expect(others.length, `19 other conversations (${railBefore.length} rail rows)`).toBe(19);
      const find = hank.page.getByPlaceholder('Find a chat');
      const steps: Array<Record<string, unknown>> = [{ step: 0, to: callTid, ...(await readDock()) }];
      // 19 other conversations, back to the call's every 5th switch, and back at the end.
      const plan: string[] = [];
      for (let i = 0; i < 19; i++) { plan.push(others[i]!); if (i % 5 === 4) plan.push(callTid); }
      plan.push(callTid);
      for (const [i, tid] of plan.entries()) {
        const row = hank.page.locator('li', { has: hank.page.getByTestId(tid) }).getByTestId('conversation-row');
        let via = 'rail';
        try {
          if (!(await row.count())) await expandRail();
          if (!(await row.count())) {
            via = 'find';
            const peer = peers.find((p) => tid.endsWith(lobbyWith(p)))!;
            await find.fill(peer);
          }
          await row.first().click({ timeout: 10_000 });
          if (via === 'find') await find.fill('');
        } catch (e) {
          save('C5', 'c5-debug-rail.json', { tid, railBefore, railNow: await railIds(), steps });
          throw e;
        }
        await hank.page.waitForTimeout(700);
        const onCall = tid === callTid;
        if (onCall) await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 }).catch(() => {});
        const s = await readDock();
        if (i === 0) await hank.page.screenshot({ path: path.join(AUDIT, 'C5', 'c5-hank-other-conversation.png') });
        steps.push({ step: i + 1, to: tid.replace(/^.*-row-menu-/, ''), via, onCallConversation: onCall, shelf: s.chrome === 'shelf', ...s });
      }
      const maxTargets = Math.max(...steps.map((s) => ((s.targets as string[] | null) ?? []).length));
      const wrongShelf = steps.slice(1).filter((s) => (s.onCallConversation as boolean) !== (s.shelf as boolean));
      const remoteAtEnd = await remoteTileCount(hank.page);
      save('C5', 'c5-log.json', { what: 'hank on a DM call with carol switches conversations via the rail: 19 other DMs + back to the call\'s DM', at: new Date().toISOString(), switches: plan.length, distinctConversations: new Set(plan).size, maxDockTargets: maxTargets, wrongShelfSteps: wrongShelf, remoteTilesAtEnd: remoteAtEnd, steps });
      await hank.page.screenshot({ path: path.join(AUDIT, 'C5', 'c5-hank-back-on-call.png') });
      expect(maxTargets).toBeLessThanOrEqual(2);
      expect(wrongShelf).toEqual([]);
      expect(remoteAtEnd).toBe(1);
    } finally {
      await leaveAll(users);
    }
  });

  test('C6: join smoothness on the shelf — first remote frame ≤ 2 s after accepted, no gap > 500 ms in 10 s', async ({ browser }) => {
    test.setTimeout(600_000);
    const RUNS = Number(process.env.C6_RUNS ?? 3);
    const runs = [];
    for (let run = 0; run < RUNS; run++) {
      const users = await makeUsers(browser, ['hank', 'carol'], { width: 1280, height: 720 });
      const [hank, carol] = users as [UserHandle, UserHandle];
      try {
        await openConversation(users);
        const recH = await GatewayFrameRecorder.attach(hank.context, hank.page);
        const recC = await GatewayFrameRecorder.attach(carol.context, carol.page);
        const startSampler = (p: Page) => p.evaluate(() => {
          const w = window as unknown as { __pcs: RTCPeerConnection[]; __fd: Array<[number, number]> };
          w.__fd = [];
          const tick = async () => {
            let n = 0;
            for (const pc of w.__pcs) {
              if (pc.connectionState === 'closed') continue;
              (await pc.getStats()).forEach((s: { type: string; kind?: string; framesDecoded?: number }) => { if (s.type === 'inbound-rtp' && s.kind === 'video') n += s.framesDecoded ?? 0; });
            }
            w.__fd.push([performance.timeOrigin + performance.now(), n]);
          };
          setInterval(() => { void tick(); }, 250);
        });
        await startSampler(hank.page);
        await startSampler(carol.page);
        const t0 = Date.now();
        await hank.page.getByTestId('dm-thread-video-call').click();
        await new Hangout(carol.page).acceptIncomingCall();
        const accH = await recH.waitFor('call.accepted', { since: t0, timeoutMs: 15_000 });
        const accC = await recC.waitFor('call.accepted', { since: t0, timeoutMs: 15_000 });
        await hank.page.waitForTimeout(12_000);
        const shelfBoth = [await hank.page.locator(SHELF).count(), await carol.page.locator(SHELF).count()];
        const analyse = async (p: Page, acceptedAt: number) => {
          const fd = await p.evaluate(() => (window as unknown as { __fd: Array<[number, number]> }).__fd);
          const first = fd.find(([, n]) => n > 0);
          const firstFrameMs = first ? Math.round(first[0] - acceptedAt) : null;
          const windowEnd = acceptedAt + 10_000;
          const inWin = fd.filter(([t]) => first && t >= first[0] && t <= windowEnd);
          let lastIncrease = first ? first[0] : acceptedAt;
          let maxGap = 0;
          for (let i = 1; i < inWin.length; i++) {
            if (inWin[i]![1] > inWin[i - 1]![1]) {
              maxGap = Math.max(maxGap, inWin[i]![0] - lastIncrease);
              lastIncrease = inWin[i]![0];
            }
          }
          maxGap = Math.max(maxGap, (inWin.at(-1)?.[0] ?? lastIncrease) - lastIncrease);
          const frames10s = (inWin.at(-1)?.[1] ?? 0) - (first?.[1] ?? 0);
          return { firstFrameMsAfterAccepted: firstFrameMs, maxGapMs: Math.round(maxGap), framesDecodedFirstFrameTo10s: frames10s, samples: fd.filter(([t]) => t >= acceptedAt - 500 && t <= windowEnd).map(([t, n]) => [Math.round(t - acceptedAt), n]) };
        };
        runs.push({ run, hank: await analyse(hank.page, accH.t), carol: await analyse(carol.page, accC.t), shelfBoth });
        await recH.detach();
        await recC.detach();
      } finally {
        await leaveAll(users);
      }
      await new Promise((r) => setTimeout(r, 3_000));
    }
    const worstFirst = Math.max(...runs.flatMap((r) => [r.hank.firstFrameMsAfterAccepted ?? Infinity, r.carol.firstFrameMsAfterAccepted ?? Infinity]));
    const worstGap = Math.max(...runs.flatMap((r) => [r.hank.maxGapMs, r.carol.maxGapMs]));
    save('C6', 'c6-log.json', { what: `hank ↔ carol DM call from the header, both on the shelf; inbound video framesDecoded summed over the page's PCs every 250 ms from before the ring; ${RUNS} runs`, at: new Date().toISOString(), worstFirstFrameMs: worstFirst, worstGapMs: worstGap, runs });
    expect(worstFirst).toBeLessThanOrEqual(2_000);
    expect(worstGap).toBeLessThanOrEqual(500);
  });
});

