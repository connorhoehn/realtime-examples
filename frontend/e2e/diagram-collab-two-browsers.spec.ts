// frontend/e2e/diagram-collab-two-browsers.spec.ts
//
// Does the collaborative diagram board actually work between two real browsers?
//
// ## Why this spec exists
//
// Everything that makes `/diagram/:id` a COLLABORATIVE surface is invisible to
// a unit test. `useCollaborativeDiagram` can be exercised with two in-process
// Y.Docs and a fake awareness, and it will pass while the real thing is broken,
// because the parts that break live between the processes: the gateway's
// `doc:<id>` channel fan-out, the server snapshot a reloading tab hydrates
// from, and the awareness frames that carry a peer's cursor and name.
//
// So this spec runs two isolated browser contexts against the real gateway and
// measures the SCENE, not the pixels. Excalidraw paints to a <canvas>, so there
// is no DOM node per shape to assert on — a screenshot diff would be the only
// alternative, and it cannot tell "the shape synced" from "the shape was
// re-rendered locally". Instead every reading below comes from Excalidraw's own
// imperative API (`getSceneElements()`, `getAppState().collaborators`) and from
// the y-protocols `Awareness` instance behind it: the same objects the feature
// itself is built on.
//
// ## What each test would catch
//
//   1. sync both ways     — a one-directional binding. Very easy to ship: the
//                           writer commits and the reader observes, and if the
//                           observer is only wired on one side you see your own
//                           shapes appear and assume it worked.
//   2. persistence        — "it syncs live but nothing was ever written". The
//                           reload is the only way to see it; a live session
//                           looks identical either way.
//   3. live pointers      — presence that renders a body but never a position.
//   4. leaving            — a ghost collaborator, which is what you get when
//                           departure is never signalled and you are really
//                           watching a stale-state timeout expire.
//   5. cross-board        — board B receiving board A's elements. Cross-talk
//                           looks EXACTLY like success from inside one board.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080
//
// The board is created fresh per run from a nonce, so nothing here depends on
// or disturbs another run's state, and `?as=e2e-<name>-<nonce>` mints isolated
// dev subjects (useAuth.ts) so the two peers are genuinely different users and
// never share a rate-limit bucket with a human's browser session.
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/diagram-collab-two-browsers.spec.ts \
//       --project=chromium --retries=0 --workers=1
//
// ## Surfaces covered
//
// The STANDALONE board (`/diagram/:id`) only. The diagram also appears inside a
// document as a `macro:diagram` block and as a Diagram document shape; those
// share `useCollaborativeDiagram` and `ExcalidrawCanvas` but reach them through
// a page-owned Y.Doc with a `excalidraw:<blockId>` root instead of owning the
// whole doc, which is a different code path for hydration and for the awareness
// `blockId` filter. They are not covered here.

import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// ---------------------------------------------------------------------------
// In-page instrumentation
// ---------------------------------------------------------------------------

/**
 * Installed before any app code runs.
 *
 * `__handles()` reaches the two objects this spec measures. Neither is on
 * `window`: `ExcalidrawCanvas` keeps the Excalidraw API in a `useRef`, and the
 * awareness belongs to the `GatewayProvider` that `useYjsDoc` holds in another
 * one. Rather than ask the product to export test hooks it does not otherwise
 * need, we walk up React's fiber tree from the canvas host and pick the refs
 * out of the hook chain.
 *
 * That is a deliberate trade. It couples this spec to React internals
 * (`__reactFiber$*`, `fiber.memoizedState`), which are private — but it does
 * NOT couple it to anything about the diagram feature, and the alternative
 * couplings are worse: a test-only `window` export would be product code that
 * exists to make a test pass, and asserting on pixels cannot distinguish a
 * synced shape from a locally re-rendered one. If React ever changes its fiber
 * layout, every test here fails loudly on `no excalidraw API` rather than
 * silently passing, which is the failure mode we want.
 *
 * The search is by DUCK TYPE (`ref.current.getSceneElements` /
 * `ref.current.awareness.getStates`) and starts at the canvas host, so the
 * nearest matching ref wins and no hook ordering is assumed.
 */
const INSTRUMENT = `
(() => {
  // Changes on every document load. The Vite dev server full-reloads every open
  // tab whenever a frontend source file changes — which happens constantly while
  // someone is working on this feature — and a reload wipes the Y.Doc, the
  // socket and the awareness. That looks EXACTLY like sync dying. Every
  // measurement below carries this so a reload can be reported as a reload.
  window.__bootId = Math.random().toString(36).slice(2, 10);

  window.__handles = () => {
    const host = document.querySelector('[data-testid="excalidraw-canvas"]');
    if (!host) return { error: 'no [data-testid=excalidraw-canvas] on the page' };
    const key = Object.keys(host).find((k) => k.startsWith('__reactFiber$'));
    if (!key) return { error: 'no React fiber on the canvas host' };
    let fiber = host[key];
    let api = null;
    let awareness = null;
    let hops = 0;
    while (fiber && hops < 80) {
      hops++;
      let hook = fiber.memoizedState;
      let hi = 0;
      while (hook && hi < 80) {
        hi++;
        const st = hook.memoizedState;
        const cur = st && typeof st === 'object' ? st.current : null;
        if (!api && cur && typeof cur.getSceneElements === 'function') api = cur;
        if (!awareness && cur && cur.awareness && typeof cur.awareness.getStates === 'function') {
          awareness = cur.awareness;
        }
        hook = hook.next;
      }
      fiber = fiber.return;
    }
    return { api, awareness };
  };
})();
`;

/** One shape on the shared scene, reduced to what a cross-browser claim needs. */
interface SceneElement {
  id: string;
  type: string;
  /** Rounded so a sub-pixel difference between two renderers is not a diff. */
  x: number;
  y: number;
  isDeleted: boolean;
}

/** One remote participant, as EXCALIDRAW currently believes them to be. */
interface Collaborator {
  /** The peer's y-protocols clientID, stringified. */
  clientId: string;
  /** What Excalidraw would print on the cursor label. */
  username: string;
  color: string | null;
  /** Scene coordinates, or null when this peer has no live pointer. */
  pointer: [number, number] | null;
}

interface Board {
  /** Identifies the document load. A change means the tab reloaded under us. */
  bootId: string;
  url: string;
  /** Present so a missing API is reported as such rather than as an empty scene. */
  apiFound: boolean;
  awarenessFound: boolean;
  /** Non-deleted elements only — a tombstone is not something a user can see. */
  elements: SceneElement[];
  /**
   * Excalidraw's own collaborator map, which is what it renders cursors from.
   * Asserting here rather than on our `collaborators` array is deliberate: it
   * is the last hop, so a binding that computes peers correctly but never
   * pushes them into `updateScene` still fails.
   */
  collaborators: Collaborator[];
  /** Every clientID in this tab's awareness, self included. */
  awarenessClients: number[];
  /** This tab's own clientID, so "self" can be excluded unambiguously. */
  selfClient: number | null;
  /** Excalidraw viewport, for converting between scene and client coordinates. */
  viewport: { scrollX: number; scrollY: number; zoom: number; offsetLeft: number; offsetTop: number } | null;
}

async function read(page: Page): Promise<Board> {
  return page.evaluate(() => {
    const w = window as never as {
      __bootId?: string;
      __handles: () => { api?: unknown; awareness?: unknown; error?: string };
    };
    const out: Record<string, unknown> = {
      bootId: w.__bootId ?? 'unknown',
      url: location.href,
      apiFound: false,
      awarenessFound: false,
      elements: [],
      collaborators: [],
      awarenessClients: [],
      selfClient: null,
      viewport: null,
    };

    const { api, awareness } = w.__handles() as {
      api?: {
        getSceneElements: () => readonly Record<string, unknown>[];
        getAppState: () => Record<string, unknown>;
      };
      awareness?: { clientID: number; getStates: () => Map<number, unknown> };
    };

    if (api) {
      out.apiFound = true;
      out.elements = api
        .getSceneElements()
        .filter((e) => !e.isDeleted)
        .map((e) => ({
          id: e.id as string,
          type: e.type as string,
          x: Math.round(e.x as number),
          y: Math.round(e.y as number),
          isDeleted: !!e.isDeleted,
        }));

      const st = api.getAppState();
      const collabs = st.collaborators;
      if (collabs instanceof Map) {
        out.collaborators = Array.from(collabs.entries()).map(([k, v]) => {
          const c = v as Record<string, unknown>;
          const ptr = c.pointer as { x: number; y: number } | undefined;
          const col = c.color as { stroke?: string } | undefined;
          return {
            clientId: String(k),
            username: (c.username as string) ?? '',
            color: col?.stroke ?? null,
            pointer: ptr ? [Math.round(ptr.x), Math.round(ptr.y)] : null,
          };
        });
      }
      const zoom = st.zoom as { value: number } | undefined;
      out.viewport = {
        scrollX: (st.scrollX as number) ?? 0,
        scrollY: (st.scrollY as number) ?? 0,
        zoom: zoom?.value ?? 1,
        offsetLeft: (st.offsetLeft as number) ?? 0,
        offsetTop: (st.offsetTop as number) ?? 0,
      };
    }

    if (awareness) {
      out.awarenessFound = true;
      out.selfClient = awareness.clientID;
      out.awarenessClients = Array.from(awareness.getStates().keys());
    }

    return out as never as Board;
  });
}

function fmt(label: string, b: Board): string {
  return [
    `${label}:`,
    `boot=${b.bootId}`,
    `api=${b.apiFound}`,
    `elements=[${b.elements.map((e) => `${e.type}@${e.x},${e.y}`).join(' ')}]`,
    `collaborators=[${b.collaborators
      .map((c) => `${c.clientId}:${c.username}${c.pointer ? `@${c.pointer[0]},${c.pointer[1]}` : ':NO-POINTER'}`)
      .join(' ')}]`,
    `awareness=[${b.awarenessClients.join(',')}] self=${b.selfClient}`,
  ].join(' ');
}

/**
 * Refuses to read a measurement taken across a page reload.
 *
 * See `__bootId` above. Without this, a Vite full-reload — which two agents
 * working in this tree will trigger constantly — is indistinguishable from the
 * feature dropping every element and every peer, and this spec would blame the
 * diagram for someone else's file save.
 *
 * Compared against the peer's OWN baseline, never against another tab's: each
 * context boots independently, so two tabs never share a boot id and a
 * cross-tab comparison would report a reload on every single call.
 */
function assertNoReload(peer: Peer, b: Board, what: string): void {
  expect(
    b.bootId,
    `${peer.label}'s tab RELOADED during "${what}" (${peer.bootId} → ${b.bootId}), so this run ` +
      `measured nothing. Almost always the Vite dev server full-reloading on a frontend source ` +
      `change — re-run on a quiet tree.`,
  ).toBe(peer.bootId);
}

// ---------------------------------------------------------------------------
// Peers
// ---------------------------------------------------------------------------

interface Peer {
  page: Page;
  context: BrowserContext;
  label: string;
  /** Display name useAuth mints for this `?as=` persona. */
  expectedName: string;
  /**
   * The boot id this tab started on. Mutable because a test may reload this
   * peer DELIBERATELY (the persistence test does), and after that the new load
   * is the baseline an accidental Vite reload has to be measured against.
   */
  bootId: string;
}

const NONCE = Math.random().toString(36).slice(2, 8);
const BOARD = `e2e-collab-${NONCE}`;
const OTHER_BOARD = `e2e-collab-${NONCE}-other`;

async function openBoard(
  browser: Browser,
  persona: string,
  expectedName: string,
  boardId: string,
): Promise<Peer> {
  const context = await browser.newContext();
  await context.addInitScript(INSTRUMENT);
  const page = await context.newPage();
  // `?as=e2e-<persona>-<nonce>` mints an ISOLATED dev subject that keeps the
  // base persona's display NAME — which is what makes the collaborator-label
  // assertion below meaningful — while never colliding with a human's session.
  await page.goto(`/diagram/${boardId}?as=e2e-${persona}-${NONCE}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForSelector('[data-testid="excalidraw-canvas"]', { timeout: 60_000 });

  // Readiness is the API being reachable AND the socket being up — not the
  // canvas being painted. A board whose provider has not synced yet reads as an
  // empty scene, which is exactly the false negative this spec must not produce.
  await expect(page.getByTestId('connected-indicator')).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => (await read(page)).apiFound, {
      timeout: 30_000,
      message: `${persona}: the Excalidraw imperative API never became reachable`,
    })
    .toBe(true);

  return { page, context, label: persona, expectedName, bootId: (await read(page)).bootId };
}

/** Where scene coordinate (x, y) currently sits in the viewport. */
async function toClient(page: Page, sceneX: number, sceneY: number): Promise<{ x: number; y: number }> {
  const { viewport } = await read(page);
  if (!viewport) throw new Error('no Excalidraw viewport — the API was not reachable');
  return {
    x: (sceneX + viewport.scrollX) * viewport.zoom + viewport.offsetLeft,
    y: (sceneY + viewport.scrollY) * viewport.zoom + viewport.offsetTop,
  };
}

/**
 * Draws one shape with a real gesture: pick the tool with its keyboard
 * shortcut, then drag.
 *
 * NOT `api.updateScene()`. An injected element would exercise the commit path
 * without the pointer handling around it, and the whole reason this spec is a
 * browser test is that the gesture is where the two halves meet.
 *
 * The leading click parks the pointer on empty canvas so that whatever the
 * previous test left selected is dropped first — a drag that starts inside an
 * existing shape MOVES it instead of creating anything.
 */
async function drawShape(
  page: Page,
  toolKey: string,
  scene: { x: number; y: number; w: number; h: number },
): Promise<void> {
  const park = await toClient(page, scene.x - 60, scene.y - 60);
  await page.mouse.move(park.x, park.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await page.keyboard.press(toolKey);

  const from = await toClient(page, scene.x, scene.y);
  const to = await toClient(page, scene.x + scene.w, scene.y + scene.h);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
}

/** Non-deleted element ids on this board, sorted, for set comparison. */
function ids(b: Board): string[] {
  return b.elements.map((e) => e.id).sort();
}

/** Peers this tab can see, excluding itself. */
function peersOf(b: Board): number[] {
  return b.awarenessClients.filter((c) => c !== b.selfClient).sort();
}

/**
 * Waits until `page` holds an element with the given type, and returns the
 * whole reading. Polls rather than sleeping so a fast sync is not charged the
 * worst-case wait, and so the failure message carries the last real state.
 */
async function waitForShape(
  page: Page,
  type: string,
  label: string,
  timeoutMs = 20_000,
): Promise<Board> {
  const deadline = Date.now() + timeoutMs;
  let last: Board | null = null;
  while (Date.now() < deadline) {
    last = await read(page);
    if (last.elements.some((e) => e.type === type)) return last;
    await page.waitForTimeout(400);
  }
  throw new Error(
    `${label}: a "${type}" never arrived within ${timeoutMs}ms. Last reading — ${
      last ? fmt(label, last) : 'none'
    }`,
  );
}

// ---------------------------------------------------------------------------
// The spec
// ---------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('a diagram board shared by two browsers', () => {
  // Three contexts, a real gateway round trip per shape, and one test that
  // deliberately sits idle for 40s to see what presence does when nobody moves.
  test.setTimeout(240_000);

  let alice: Peer;
  let bob: Peer;
  /** A peer on a DIFFERENT board, open the whole run as the cross-talk control. */
  let eve: Peer;

  test.beforeAll(async ({ browser }) => {
    // Personas chosen so the two peers have DIFFERENT display names — a
    // collaborator label is only worth asserting if the wrong name is a name
    // the run could plausibly have produced.
    alice = await openBoard(browser, 'hank', 'Hank Anderson', BOARD);
    bob = await openBoard(browser, 'carol', 'Carol Martinez', BOARD);
    eve = await openBoard(browser, 'diana', 'Diana Lee', OTHER_BOARD);

    // A fresh board starts empty on every peer. If it does not, the nonce is
    // not doing its job and every later count is measuring another run.
    for (const p of [alice, bob, eve]) {
      const b = await read(p.page);
      console.log(fmt(`INIT-${p.label}`, b));
      expect(b.elements, `${p.label} opened a board that was not empty`).toEqual([]);
    }
  });

  test.afterAll(async () => {
    await Promise.allSettled([alice?.context.close(), bob?.context.close(), eve?.context.close()]);
  });

  // ── 1. Element sync, BOTH directions ────────────────────────────────────
  //
  // Both halves matter and they are separate code paths on each peer: the
  // drawing side runs `commitLocal` into the Y.Doc, the watching side runs the
  // binding's deep observer into `reconcileElements` + `updateScene`. A peer
  // wired for one and not the other still sees its OWN shapes appear, so a
  // one-directional test cannot tell the difference.
  test('a shape drawn in one browser appears in the other, both ways', async () => {
    // ── Alice → Bob
    await drawShape(alice.page, 'r', { x: 220, y: 180, w: 140, h: 90 });
    const aliceAfterOwn = await waitForShape(alice.page, 'rectangle', 'alice(own)');
    const bobSeesRect = await waitForShape(bob.page, 'rectangle', 'bob(remote)');
    console.log(fmt('A-DREW-RECT alice', aliceAfterOwn));
    console.log(fmt('A-DREW-RECT bob', bobSeesRect));
    assertNoReload(alice, aliceAfterOwn, 'alice → bob rectangle');
    assertNoReload(bob, bobSeesRect, 'alice → bob rectangle');

    // Same ELEMENT, not merely the same shape type. Two peers that each
    // rendered a local rectangle would satisfy a type-only assertion.
    expect(ids(bobSeesRect), 'bob has a rectangle, but not the one alice drew').toEqual(
      ids(aliceAfterOwn),
    );
    const aRect = aliceAfterOwn.elements.find((e) => e.type === 'rectangle')!;
    const bRect = bobSeesRect.elements.find((e) => e.type === 'rectangle')!;
    // Position too: a binding that syncs ids but drops geometry is a real
    // failure mode, since `x`/`y` are per-property LWW writes of their own.
    expect([bRect.x, bRect.y], 'the rectangle landed somewhere else in bob').toEqual([aRect.x, aRect.y]);

    // ── Bob → Alice, on the SAME live session. The reverse path is not the
    // forward path run backwards: bob's binding has been in observer mode until
    // now, and this is the first time it writes.
    await drawShape(bob.page, 'o', { x: 480, y: 300, w: 120, h: 100 });
    const bobAfterOwn = await waitForShape(bob.page, 'ellipse', 'bob(own)');
    const aliceSeesEllipse = await waitForShape(alice.page, 'ellipse', 'alice(remote)');
    console.log(fmt('B-DREW-ELLIPSE bob', bobAfterOwn));
    console.log(fmt('B-DREW-ELLIPSE alice', aliceSeesEllipse));
    assertNoReload(alice, aliceSeesEllipse, 'bob → alice ellipse');
    assertNoReload(bob, bobAfterOwn, 'bob → alice ellipse');

    // Both peers now hold BOTH shapes. Convergence, not just delivery — a peer
    // that applied the remote ellipse by REPLACING its scene would pass a
    // "the ellipse arrived" check and fail this one.
    expect(ids(aliceSeesEllipse), 'alice and bob did not converge on the same scene').toEqual(
      ids(bobAfterOwn),
    );
    expect(aliceSeesEllipse.elements).toHaveLength(2);
  });

  // ── 2. It was actually WRITTEN ──────────────────────────────────────────
  //
  // The one test that separates "synced" from "persisted". Everything above is
  // satisfied by a purely peer-to-peer session in which the server stores
  // nothing: both tabs hold the scene in memory and each got it from the other.
  // Only a peer that throws its memory away and asks the server can tell.
  //
  // `page.reload()` and not a new context on purpose — the identity lives in
  // sessionStorage, so a reload comes back as the SAME user, which is the case
  // a real user hits and the one where a client-side cache could hide a missing
  // server write.
  test('the drawing survives a reload — it was written, not just broadcast', async () => {
    const beforeReload = await read(bob.page);
    expect(beforeReload.elements).toHaveLength(2);

    await bob.page.reload({ waitUntil: 'domcontentloaded' });
    await bob.page.waitForSelector('[data-testid="excalidraw-canvas"]', { timeout: 60_000 });
    await expect
      .poll(async () => (await read(bob.page)).apiFound, { timeout: 30_000 })
      .toBe(true);
    // This reload was ours. Re-baseline so a LATER accidental one is still
    // caught rather than being masked by the difference we just caused.
    bob.bootId = (await read(bob.page)).bootId;
    expect(bob.bootId, 'the reload did not produce a new document load').not.toBe(
      beforeReload.bootId,
    );

    // Hydration is a retry loop in ExcalidrawCanvas (the snapshot and
    // Excalidraw's own init race), so poll for the count rather than sampling
    // once and calling an unfinished hydrate a data-loss bug.
    let after: Board | null = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      after = await read(bob.page);
      if (after.elements.length >= 2) break;
      await bob.page.waitForTimeout(500);
    }
    console.log(fmt('BOB-AFTER-RELOAD', after!));

    expect(
      ids(after!),
      `bob reloaded and the board came back with ${after!.elements.length} of 2 shapes. ` +
        `Both peers held them in memory, so this is the server snapshot for doc:${BOARD} — ` +
        `either the update never reached the gateway, or it was never snapshotted, or the ` +
        `hydrate path in ExcalidrawCanvas gave up before it landed.`,
    ).toEqual(ids(beforeReload));

    // The reload must not have cost alice anything either — a peer rejoining
    // should not be able to push a stale or empty scene over the shared doc.
    const aliceAfter = await read(alice.page);
    expect(ids(aliceAfter), "bob's reload changed alice's scene").toEqual(ids(beforeReload));
  });

  // ── 5. The negative case ────────────────────────────────────────────────
  //
  // Runs before the presence tests because it needs a live, healthy session and
  // it is the assertion most likely to pass VACUOUSLY: a board that receives
  // nothing because sync is broken everywhere also "does not receive the other
  // board's elements".
  //
  // Which is why the positive control is not a separate step here — it is the
  // two tests above, which just proved that the very shapes eve must not have
  // did reach a peer that was supposed to get them, through the same gateway,
  // in the same run, seconds earlier.
  test('a different board does not receive this board’s elements', async () => {
    const onBoard = await read(alice.page);
    const other = await read(eve.page);
    console.log(fmt('CROSSTALK-board1', onBoard));
    console.log(fmt('CROSSTALK-board2', other));

    // The control: the shapes exist and are on board 1 right now.
    expect(onBoard.elements.length, 'board 1 is empty, so this test proves nothing').toBeGreaterThan(0);

    expect(
      other.elements,
      `the board at /diagram/${OTHER_BOARD} received /diagram/${BOARD}'s elements. ` +
        `Both would look correct from inside a single board — the channel key (doc:<id>) ` +
        `or the Y.Doc root name is not actually scoping anything.`,
    ).toEqual([]);

    // Presence must be scoped too. A peer leaking across boards would put a
    // stranger's cursor on a canvas they have never opened.
    expect(
      peersOf(other),
      `the other board can see peers from /diagram/${BOARD} in its awareness`,
    ).toEqual([]);

    // And the reverse: board 1 must not have picked eve up.
    const board1Peers = peersOf(onBoard);
    const evePeer = await read(eve.page);
    expect(
      board1Peers.includes(evePeer.selfClient!),
      'a peer on a different board showed up in this board’s awareness',
    ).toBe(false);
  });

  // ── 3. Live pointers ────────────────────────────────────────────────────
  //
  // Sampled WHILE alice is moving, on purpose. Excalidraw's collaborator entry
  // carries the pointer only for as long as the peer keeps publishing one, so a
  // reading taken after the motion stops says nothing about whether pointers
  // work — see the `test.fail` immediately after this one, which is about
  // exactly that.
  //
  // The assertion is on the SCENE coordinate, converted through bob's own
  // viewport, not on a screen position: the two tabs are the same size here but
  // nothing guarantees that, and a pointer that is right in pixels and wrong in
  // scene space would land on a different shape.
  test('bob sees alice’s pointer move across the board', async () => {
    const target = { x: 640, y: 220 };
    let sighting: Collaborator | null = null;
    const trail: string[] = [];

    // Keep the pointer moving and sample bob on each step. 25 steps at ~80ms
    // comfortably outruns the 50ms publish throttle and the 60ms collaborator
    // coalesce window on the receiving side.
    for (let i = 0; i < 25 && !sighting; i++) {
      const sx = target.x - 120 + i * 5;
      const sy = target.y - 60 + i * 2.5;
      const c = await toClient(alice.page, sx, sy);
      await alice.page.mouse.move(c.x, c.y);
      await alice.page.waitForTimeout(80);

      const b = await read(bob.page);
      const withPointer = b.collaborators.find((x) => x.pointer !== null);
      trail.push(
        `alice@${Math.round(sx)},${Math.round(sy)} -> bob:[${b.collaborators
          .map((x) => `${x.username}${x.pointer ? `@${x.pointer}` : ':none'}`)
          .join(' ')}]`,
      );
      // Only accept a sighting once alice is near the target, so the assertion
      // below compares against a position she actually held.
      if (withPointer && i > 18) sighting = withPointer;
    }
    console.log('POINTER TRAIL:', trail.slice(-6).join(' | '));

    expect(
      sighting,
      `bob never saw a collaborator with a pointer while alice moved across the canvas. ` +
        `Trail: ${trail.slice(-6).join(' | ')}`,
    ).not.toBeNull();

    // "Roughly" is the honest word: the publish is throttled to 50ms and the
    // receiver coalesces for 60ms, so bob is always a few samples behind. A
    // 200px box is far tighter than the 1544px canvas and would still catch a
    // pointer that was mis-scaled, unconverted, or stuck at the origin.
    const [px, py] = sighting!.pointer!;
    expect(
      Math.abs(px - target.x),
      `bob's copy of alice's pointer is at scene x=${px}, alice was around x=${target.x}`,
    ).toBeLessThan(200);
    expect(
      Math.abs(py - target.y),
      `bob's copy of alice's pointer is at scene y=${py}, alice was around y=${target.y}`,
    ).toBeLessThan(200);
    expect([px, py], 'the pointer is pinned at the scene origin — it is not being published').not.toEqual([0, 0]);
  });

  // ── 3b. …with the right name ────────────────────────────────────────────
  //
  // MARKED test.fail — measured "Anonymous" on 2026-09-02.
  //
  // A cursor with no name is not presence, it is a dot. Excalidraw prints
  // `collaborator.username` on the label, and `ExcalidrawCanvas` fills it from
  // `collaborator.displayName`, which `useCollaborativeDiagram` reads off the
  // PEER's `user` awareness field.
  //
  // Nothing writes that field on this page. `useCollaborativeDiagram` takes a
  // `user` prop (DiagramBoardPage passes a real one, with a per-identity
  // colour) and the shipped build stores it in a ref it never reads — the
  // header comment says `useAwarenessState` is "the single writer of the `user`
  // field", and `useAwarenessState` is mounted by the DOCUMENT editor, not by
  // the standalone board. So on `/diagram/:id` every peer publishes `diagram`
  // and nothing else, and every peer therefore renders as "Anonymous" in the
  // default blue (#3b82f6) instead of their own identity colour.
  //
  // Waiting for: the realtime-modules pin in frontend/package.json to move past
  // `#1afcf924` to a build where the diagram presence record carries its own
  // identity. That work is in flight in ~/Projects/realtime-modules — the
  // working tree there already nests `user` inside the diagram record — but the
  // installed dist under frontend/node_modules is still the old one.
  test('the collaborator bob sees is labelled with alice’s name', async () => {
    test.fail();

    // Re-establish a pointer so there is definitely a collaborator to inspect;
    // the previous test's sighting is stale by now.
    for (let i = 0; i < 12; i++) {
      const c = await toClient(alice.page, 500 + i * 6, 260 + i * 3);
      await alice.page.mouse.move(c.x, c.y);
      await alice.page.waitForTimeout(70);
    }
    const b = await read(bob.page);
    console.log(fmt('NAME-CHECK bob', b));

    expect(b.collaborators.length, 'bob sees no collaborator at all').toBeGreaterThan(0);
    expect(
      b.collaborators.map((c) => c.username),
      `bob is rendering alice's cursor without her name`,
    ).toContain(alice.expectedName);
  });

  // ── 3c. …that does not vanish the moment they stop ──────────────────────
  //
  // MARKED test.fail — measured on 2026-09-02: bob's copy of alice's pointer
  // goes null within ~1s of alice going still, and again the instant alice
  // touches the scene.
  //
  // Cause is a lost-update between the two things that publish presence.
  // `ExcalidrawCanvas` calls `publishPointer({ pointer, button })` from
  // `onPointerUpdate` and `publishPointer({ selectedElementIds })` from
  // `onChange`, and in the shipped build `publishPointer` REPLACES the whole
  // `diagram` awareness record rather than merging into it. `onChange` fires
  // last on any scene interaction, so the selection-only write lands on top and
  // erases the pointer. Excalidraw then draws no cursor for that peer.
  //
  // The effect a user sees: everyone else's cursor blinks out whenever they
  // pause, which is most of the time.
  //
  // Waiting for: the same realtime-modules pin bump as 3b — the in-flight
  // rewrite keeps a `presenceRef` and merges each partial update into it.
  test('alice’s cursor stays visible to bob when she stops moving', async () => {
    test.fail();

    for (let i = 0; i < 12; i++) {
      const c = await toClient(alice.page, 300 + i * 8, 420 + i * 4);
      await alice.page.mouse.move(c.x, c.y);
      await alice.page.waitForTimeout(70);
    }
    const moving = await read(bob.page);
    expect(
      moving.collaborators.some((c) => c.pointer !== null),
      'precondition failed: bob never saw the pointer even while alice was moving',
    ).toBe(true);

    // Alice is present and idle — not gone. Well inside any staleness window.
    await bob.page.waitForTimeout(3_000);
    const still = await read(bob.page);
    console.log(fmt('STOPPED-MOVING bob', still));

    expect(
      still.collaborators.some((c) => c.pointer !== null),
      `alice is still on the board but her cursor disappeared from bob ${3}s after she stopped moving`,
    ).toBe(true);
  });

  // ── 4. Leaving is visible ───────────────────────────────────────────────
  //
  // A third peer joins, is seen, then has its whole browser context closed —
  // the abrupt case, which is what a crashed tab or a dropped network does and
  // which no client-side unmount handler gets to run for.
  //
  // The latency is LOGGED rather than asserted tightly, because what it is
  // tells you which mechanism you are watching: a departure that is signalled
  // clears in well under a second, and one that clears at ~30s is not a
  // departure signal at all, it is y-protocols' `outdatedTimeout` expiring a
  // state nobody refreshed. The test that pins that difference down is the next
  // one.
  test('a peer that closes its browser stops being a collaborator', async ({ browser }) => {
    const carl = await openBoard(browser, 'frank', 'Frank Wilson', BOARD);

    // Make carl publish, so he is a real presence rather than a silent socket.
    for (let i = 0; i < 10; i++) {
      const c = await toClient(carl.page, 700 + i * 6, 500 + i * 3);
      await carl.page.mouse.move(c.x, c.y);
      await carl.page.waitForTimeout(70);
    }
    const carlId = (await read(carl.page)).selfClient!;

    await expect
      .poll(async () => peersOf(await read(bob.page)).includes(carlId), {
        timeout: 20_000,
        message: `bob never saw the third peer (client ${carlId}) arrive, so his leaving proves nothing`,
      })
      .toBe(true);
    console.log(fmt('THIRD-PEER-PRESENT bob', await read(bob.page)));

    const t0 = Date.now();
    await carl.context.close();

    let goneAfterMs: number | null = null;
    while (Date.now() - t0 < 60_000) {
      const b = await read(bob.page);
      if (!peersOf(b).includes(carlId) && !b.collaborators.some((c) => c.clientId === String(carlId))) {
        goneAfterMs = Date.now() - t0;
        break;
      }
      await bob.page.waitForTimeout(500);
    }
    console.log(`DEPARTURE VISIBLE AFTER: ${goneAfterMs ?? '>60000'}ms`);

    expect(
      goneAfterMs,
      `a peer whose browser closed is still a collaborator on bob's board 60s later — ` +
        `bob will keep rendering a cursor for someone who is not there`,
    ).not.toBeNull();
  });

  // ── 4b. …and staying is visible too ─────────────────────────────────────
  //
  // MARKED test.fail — measured on 2026-09-02: alice is dropped from bob's
  // awareness after ~24s of not touching anything, while her tab is open and
  // her socket is fine.
  //
  // This is the assertion that makes the previous test mean something. Presence
  // here is not "who is connected", it is "who published recently": nothing
  // heartbeats the diagram awareness record, so y-protocols' 30s
  // `outdatedTimeout` reaps every peer who is merely READING the board. A peer
  // who left and a peer who is sitting still are the same event, arriving after
  // the same delay — so "leaving is visible" is currently true only by
  // accident, and the price is that anyone watching quietly disappears.
  //
  // Waiting for: something that refreshes the local awareness state on a timer
  // (or a real departure signal from the gateway, which would let the timeout
  // be the backstop it is meant to be rather than the mechanism).
  test('a peer who is still on the board does not disappear while idle', async () => {
    test.fail();

    // One publish to put alice on the board, then complete stillness.
    const c = await toClient(alice.page, 400, 400);
    await alice.page.mouse.move(c.x, c.y);
    await alice.page.waitForTimeout(500);

    const aliceId = (await read(alice.page)).selfClient!;
    await expect
      .poll(async () => peersOf(await read(bob.page)).includes(aliceId), { timeout: 20_000 })
      .toBe(true);

    const t0 = Date.now();
    let vanishedAfterMs: number | null = null;
    while (Date.now() - t0 < 40_000) {
      await bob.page.waitForTimeout(1_000);
      if (!peersOf(await read(bob.page)).includes(aliceId)) {
        vanishedAfterMs = Date.now() - t0;
        break;
      }
    }
    console.log(`IDLE PEER VANISHED AFTER: ${vanishedAfterMs ?? 'never (survived 40s)'}`);
    console.log(fmt('AFTER-IDLE bob', await read(bob.page)));

    expect(
      vanishedAfterMs,
      `alice's tab is open and her board is on screen, but bob stopped seeing her after ` +
        `${vanishedAfterMs}ms of her not moving. Presence is tracking recent traffic, not attendance.`,
    ).toBeNull();
  });

  // ── 6. Sync has to still be there after a quiet minute ──────────────────
  //
  // MARKED test.fail — measured repeatedly on 2026-09-02, and the most serious
  // thing this spec found.
  //
  // Immediately after both tabs open, drawing syncs in both directions (test 1).
  // After roughly 30-45s during which nobody draws, it stops — permanently, in
  // BOTH directions. Each tab keeps rendering its own new shapes and never sees
  // the other's; measured across three consecutive 30s intervals the counts ran
  // A=2/B=1, A=3/B=1, A=4/B=1, and a shape drawn on B afterwards never reached A.
  //
  // The writes are NOT lost: reloading either tab brings back every shape both
  // peers drew, so the gateway accepted and snapshotted them the whole time.
  // What stops is the fan-out to an already-subscribed client. Whatever times
  // out, it is on the delivery side, and re-subscribing (which is what a reload
  // does) repairs it.
  //
  // This test deliberately runs LAST and reuses the 40s of stillness the
  // previous test already spent, so it costs almost nothing on top of it.
  //
  // Waiting for: a fix on the gateway's `doc:<id>` fan-out or on the client's
  // resubscribe. This spec turns green the moment a shape drawn after a quiet
  // minute lands on the other tab.
  test('drawing still syncs after a quiet minute', async () => {
    test.fail();

    await drawShape(alice.page, 'd', { x: 760, y: 160, w: 120, h: 90 });

    // Alice must actually have drawn it — otherwise this fails for the wrong
    // reason and the comment above would be slander.
    const aliceHas = await waitForShape(alice.page, 'diamond', 'alice(own, post-idle)');
    console.log(fmt('POST-IDLE alice', aliceHas));

    let bobHas: Board | null = null;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      bobHas = await read(bob.page);
      if (bobHas.elements.some((e) => e.type === 'diamond')) break;
      await bob.page.waitForTimeout(500);
    }
    console.log(fmt('POST-IDLE bob', bobHas!));
    // Neither tab may have reloaded during the quiet period — a Vite reload
    // would have RE-SUBSCRIBED them and repaired the very thing under test.
    assertNoReload(alice, aliceHas, 'draw after an idle period');
    assertNoReload(bob, bobHas!, 'draw after an idle period');

    expect(
      bobHas!.elements.map((e) => e.type),
      `alice drew a diamond after a quiet period and bob never received it. Both tabs are ` +
        `still open on the same board and neither reloaded. Live fan-out on doc:${BOARD} has ` +
        `stopped; the server still has the shape (a reload would show it).`,
    ).toContain('diamond');
  });
});
