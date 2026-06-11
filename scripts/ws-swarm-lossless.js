#!/usr/bin/env node
// scripts/ws-swarm-lossless.js
//
// EKS lossless-class load/correctness extension for ws-swarm.js (2026-06-11).
//
// All multi-node testing to date has been broadcast-shaped (presence/cursor):
// lossy-by-design feeds where a dropped frame is invisible because the next
// frame supersedes it. The LOSSLESS classes — chat (DDB-backed, ordered,
// every message must arrive exactly once) and crdt (Y.js update relay, every
// op must converge) — were never driven on a real cluster. This module adds
// per-sender sequence-integrity accounting (gaps / dupes / reorders counted
// SEPARATELY), end-of-run history cross-check (persistence verification), and
// CRDT convergence verification, all over the production wire contract.
//
// WIRE GROUND TRUTH (verified against installed service dist + event-catalog
// client-frames.ts v0.3.57):
//
//   chat (realtime-modules ChatService.js):
//     OUT join   {service:'chat',action:'join',channel}
//         send   {service:'chat',action:'send',channel,message,metadata}
//         history{service:'chat',action:'history',channel,limit}
//     IN  joined {type:'chat',action:'joined',channel}              (ChatService.js:189)
//         history{type:'chat',action:'history',channel,messages:[]} (ChatService.js:274,322
//                  — auto-pushed after joined, and on explicit history)
//         message{type:'chat',action:'message',channel,
//                   message:{id,clientId,channel,message,metadata,timestamp}} (ChatService.js:343)
//         sent   {type:'chat',action:'sent',messageId,channel}      (ChatService.js:253; sender-only ack)
//     NOTE: broadcastMessage calls sendToChannel with NO excludeClientId
//           (ChatService.js:352) so the SENDER also receives its own
//           chat:message. join REQUIRED before send (ChatService.js:236).
//
//   crdt (realtime-modules server/CRDTService.js):
//     OUT subscribe {service:'crdt',action:'subscribe',channel}
//         update    {service:'crdt',action:'update',channel,update:<base64 Y.js>}
//     IN  subscribed {type:'crdt',action:'subscribed',channel}      (CRDTService.js:450)
//         snapshot   {type:'crdt:snapshot',channel,snapshot:<base64>} (CRDTService.js:459; only if doc non-empty)
//         update     {type:'crdt:update',channel,update:<base64>}    (CRDTService.js:654)
//     CRITICAL: handleUpdate calls Y.applyUpdate(ydoc, decode(update))
//       (CRDTService.js:499) — the payload MUST be a valid Y.js update binary;
//       opaque JSON-base64 throws and is dropped with no broadcast. AND the DC
//       UpdateCoalescer MERGES all updates within OPERATION_BATCH_WINDOW_MS into
//       ONE crdt:update carrying mergeUpdates(...) (CRDTService.js:108-118).
//       => frame-count is NOT 1:1 with op-count by design. Correctness for CRDT
//       is therefore CONVERGENCE (every numbered op survives in the merged doc),
//       not frame sequence. We verify both: raw frame accounting AND, decoding
//       each relayed update into a receiver Y.Doc, that the converged Y.Map
//       contains every per-sender key with no gaps. This is the real CRDT
//       invariant and is robust to coalescing.

'use strict';

const Y = require('yjs');

// ---------------------------------------------------------------------------
// Per-sender sequence integrity tracker
// ---------------------------------------------------------------------------
//
// Accounts gaps / dupes / reorders SEPARATELY, per (senderId). A receiver
// observes a stream of `n` values (the sender's monotonic 1..N counter) per
// sender and we classify each observed `n`:
//   - first time, n == expected           → in-order delivery
//   - first time, n  > expected            → forward jump: (n-expected) GAPS
//                                            (provisional — a later lower n
//                                            reclassifies as reorder)
//   - first time, n  < highest-seen        → REORDER (arrived after a higher n)
//   - already seen                         → DUPE
// At finalize, any `n` in 1..max never observed is a (hard) GAP.

class SeqTracker {
  constructor() {
    // senderId -> { seen:Set<number>, max:number, reorders:number, dupes:number }
    this.bySender = new Map();
  }

  _sender(senderId) {
    let s = this.bySender.get(senderId);
    if (!s) { s = { seen: new Set(), max: 0, reorders: 0, dupes: 0 }; this.bySender.set(senderId, s); }
    return s;
  }

  observe(senderId, n) {
    if (typeof senderId !== 'string' || !Number.isInteger(n) || n < 1) return;
    const s = this._sender(senderId);
    if (s.seen.has(n)) { s.dupes++; return; }
    if (n < s.max) s.reorders++; // arrived after a strictly higher n
    s.seen.add(n);
    if (n > s.max) s.max = n;
  }

  // Final accounting across all senders. expectedMax is a map senderId->count
  // of what each sender actually SENT (so a never-arrived tail counts as a gap).
  finalize(expectedMaxBySender) {
    let gaps = 0; let dupes = 0; let reorders = 0; let delivered = 0; let expected = 0;
    const senders = new Set([...this.bySender.keys(), ...Object.keys(expectedMaxBySender || {})]);
    for (const senderId of senders) {
      const s = this.bySender.get(senderId) || { seen: new Set(), max: 0, reorders: 0, dupes: 0 };
      const sentN = (expectedMaxBySender && expectedMaxBySender[senderId]) || s.max;
      for (let i = 1; i <= sentN; i++) if (!s.seen.has(i)) gaps++;
      dupes += s.dupes;
      reorders += s.reorders;
      delivered += s.seen.size;
      expected += sentN;
    }
    return { gaps, dupes, reorders, delivered, expected };
  }
}

// ---------------------------------------------------------------------------
// CRDT helpers — produce/consume real Y.js updates carrying a numbered key.
// ---------------------------------------------------------------------------
//
// Each op writes ymap.set(`${senderId}#${n}`, t) into a sender-local Y.Doc and
// emits the *incremental* update (the delta for just that set). The receiver
// applies every relayed (possibly merged) update into a convergence Y.Doc; at
// finalize the convergence map MUST contain every numbered key.

class CrdtSender {
  constructor(senderId) {
    this.senderId = senderId;
    this.doc = new Y.Doc();
    this.map = this.doc.getMap('swarm');
    this.n = 0;
  }

  // Returns base64 of the incremental Y.js update for op n.
  nextUpdate() {
    this.n++;
    const before = Y.encodeStateVector(this.doc);
    this.map.set(`${this.senderId}#${this.n}`, Date.now());
    const delta = Y.encodeStateAsUpdate(this.doc, before);
    return { n: this.n, base64: Buffer.from(delta).toString('base64') };
  }
}

class CrdtConvergence {
  constructor() {
    this.doc = new Y.Doc();
    this.map = this.doc.getMap('swarm');
    this.applyErrors = 0;
  }

  apply(base64) {
    try {
      Y.applyUpdate(this.doc, new Uint8Array(Buffer.from(base64, 'base64')));
    } catch {
      this.applyErrors++;
    }
  }

  // expectedBySender: senderId -> count sent. Returns convergence accounting.
  verify(expectedBySender) {
    let present = 0; let missing = 0; let expected = 0;
    const keys = new Set(this.map.keys());
    for (const [senderId, count] of Object.entries(expectedBySender || {})) {
      for (let i = 1; i <= count; i++) {
        expected++;
        if (keys.has(`${senderId}#${i}`)) present++; else missing++;
      }
    }
    return { present, missing, expected, applyErrors: this.applyErrors, mapSize: keys.size };
  }
}

// ---------------------------------------------------------------------------
// Latency percentiles (per-class) — same reservoir cap pattern as Stats.
// ---------------------------------------------------------------------------

const LATENCY_SAMPLE_CAP = 250_000;

class LatencySeries {
  constructor() { this.samples = []; this._sorted = null; }
  push(ms) { if (this.samples.length < LATENCY_SAMPLE_CAP) { this.samples.push(ms); this._sorted = null; } }
  percentile(p) {
    if (this.samples.length === 0) return null;
    const sorted = this._sorted || (this._sorted = [...this.samples].sort((a, b) => a - b));
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  }
}

module.exports = { SeqTracker, CrdtSender, CrdtConvergence, LatencySeries };
