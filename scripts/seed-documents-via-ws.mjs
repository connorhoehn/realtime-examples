#!/usr/bin/env node
/**
 * seed-documents-via-ws.mjs
 *
 * Programmatically seeds the /documents page by connecting to the local-dev
 * WSG via WebSocket and issuing crdt:createDocument messages.
 *
 * Usage:
 *   node scripts/seed-documents-via-ws.mjs [--count N] [--as <userId>] [--gateway <wsUrl>]
 *
 * Options:
 *   --count N        Number of documents to create (default: 5)
 *   --as <userId>    userId to connect as (default: 'seed-bot')
 *   --gateway <url>  WebSocket gateway URL (default: ws://localhost:18080)
 *
 * The server must be running with SKIP_AUTH=true for the ?userId= param to work.
 *
 * Progress is printed to stderr; confirmed doc rows are printed as JSON to stdout.
 */

import WebSocket from 'ws';
import { pageSnapshotBase64 } from './seed/pageSnapshot.mjs';

// ── CLI args ──────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
function argVal(flag) {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : undefined;
}

const COUNT = parseInt(argVal('--count') ?? '5', 10);
const USER_ID = argVal('--as') ?? 'seed-bot';
const GATEWAY = argVal('--gateway') ?? 'ws://localhost:18080';

const DOC_TYPES = ['meeting-notes', 'spec', 'retro', 'research', 'roadmap'];
const TIMEOUT_PER_DOC_MS = 15_000;

// ── Helpers ───────────────────────────────────────────────────────────────────

function log(...parts) {
    process.stderr.write('[seed-ws] ' + parts.join(' ') + '\n');
}

function send(ws, payload) {
    ws.send(JSON.stringify(payload));
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
    const url = `${GATEWAY}?userId=${encodeURIComponent(USER_ID)}`;
    log(`Connecting to ${url} as ${USER_ID} ...`);

    let ws;
    try {
        ws = new WebSocket(url);
    } catch (err) {
        log(`ERROR: Failed to construct WebSocket: ${err.message}`);
        process.exit(1);
    }

    // Wrap the WS lifecycle in a promise so we can await it.
    await new Promise((resolve, reject) => {
        // Collect all incoming messages in a queue so we can await them.
        const incoming = [];
        const waiters = [];

        function push(msg) {
            if (waiters.length > 0) {
                const waiter = waiters.shift();
                waiter(msg);
            } else {
                incoming.push(msg);
            }
        }

        function nextMsg() {
            if (incoming.length > 0) return Promise.resolve(incoming.shift());
            return new Promise(res => waiters.push(res));
        }

        ws.on('error', (err) => {
            reject(new Error(`WebSocket error: ${err.message}`));
        });

        ws.on('close', (code, reason) => {
            // Push a sentinel so blocked nextMsg() calls unblock.
            push({ __closed: true, code, reason: reason?.toString() });
        });

        ws.on('message', (raw) => {
            let parsed;
            try {
                parsed = JSON.parse(raw.toString());
            } catch {
                // Ignore non-JSON frames.
                return;
            }
            push(parsed);
        });

        ws.on('open', async () => {
            log('Connected. Waiting for session:connected ...');
            try {
                // The server emits presence/activity setup messages before the
                // session:connected welcome. Services reject messages until
                // the session is fully established, so we must wait here.
                await withTimeout(
                    waitForSessionConnected(nextMsg),
                    TIMEOUT_PER_DOC_MS,
                    'Timed out waiting for session:connected',
                );
                log('Session ready.');
                await run(ws, nextMsg);
                resolve();
            } catch (err) {
                reject(err);
            } finally {
                if (ws.readyState === WebSocket.OPEN) ws.close();
            }
        });
    });
}

async function run(ws, nextMsg) {
    // ── Step 1: list existing documents for idempotency ───────────────────────
    log('Fetching existing documents for idempotency check ...');

    send(ws, { service: 'crdt', action: 'listDocuments' });

    const existingTitles = new Set();
    // Drain messages until we see the documentList reply — presence/activity
    // broadcasts arrive immediately on connect and can arrive before our reply.
    const listMsg = await withTimeout(
        waitForDocumentList(nextMsg),
        TIMEOUT_PER_DOC_MS,
        'Timed out waiting for documentList response',
    );

    if (listMsg.__closed) {
        throw new Error('Connection closed before documentList response');
    }
    const docs = listMsg.documents ?? [];
    for (const d of docs) {
        if (d.title) existingTitles.add(d.title);
    }
    log(`Found ${docs.length} existing document(s).`);

    // ── Step 2: determine which docs to create ────────────────────────────────
    const toCreate = [];
    for (let i = 1; i <= COUNT; i++) {
        const title = `Demo Doc ${i}`;
        if (existingTitles.has(title)) {
            log(`SKIP: "${title}" already exists.`);
        } else {
            toCreate.push({
                title,
                type: DOC_TYPES[(i - 1) % DOC_TYPES.length],
                description: `Seeded by seed-bot (doc ${i} of ${COUNT})`,
                icon: '📄',
            });
        }
    }

    if (toCreate.length === 0) {
        log('All documents already exist — nothing to create.');
        return;
    }

    log(`Creating ${toCreate.length} document(s) ...`);

    // ── Step 3: send creates and match acks ───────────────────────────────────
    // Strategy: send one at a time, wait for its documentCreated broadcast, then proceed.
    // This keeps matching trivial and avoids race conditions in the ack map.

    const results = [];

    for (const meta of toCreate) {
        log(`  → Creating "${meta.title}" (type: ${meta.type}) ...`);

        send(ws, { service: 'crdt', action: 'createDocument', meta });

        // Wait for the documentCreated broadcast that matches our title.
        const ackMsg = await withTimeout(
            waitForDocCreated(nextMsg, meta.title),
            TIMEOUT_PER_DOC_MS,
            `Timed out waiting for documentCreated ack for "${meta.title}"`,
        );

        const result = {
            sent: meta.title,
            ackTitle: ackMsg.document?.title ?? '(missing)',
            docId: ackMsg.document?.id ?? ackMsg.document?.documentId ?? '(missing)',
        };

        // The sectioned format is deprecated: make the new document a PAGE by
        // seeding its (still empty) Y.Doc with schemaVersion 2 + a body.
        if (result.docId !== '(missing)') {
            send(ws, {
                service: 'crdt', action: 'seedDocument', channel: `doc:${result.docId}`,
                sourceRevision: 'seed-documents-via-ws:page:v1', title: meta.title, type: meta.type,
                snapshot: pageSnapshotBase64({
                    id: result.docId, title: meta.title, createdBy: USER_ID, type: meta.type,
                    blocks: [{ heading: meta.title, level: 1, text: meta.description ?? '' }],
                }),
            });
            await withTimeout(
                waitForSeeded(nextMsg, `doc:${result.docId}`),
                TIMEOUT_PER_DOC_MS,
                `Timed out waiting for crdt:seeded for "${meta.title}"`,
            );
        }

        results.push(result);
        log(`  ✓ ${result.sent} → id=${result.docId}`);
        process.stdout.write(JSON.stringify(result) + '\n');
    }

    log(`Done. Created ${results.length} document(s).`);
}

/**
 * Drain messages from nextMsg() until we see the session:connected welcome.
 * The server sends presence + activity setup messages before this — we need
 * to wait for it before sending any service messages.
 */
async function waitForSessionConnected(nextMsg) {
    while (true) {
        const msg = await nextMsg();
        if (msg.__closed) return msg;
        if (msg.type === 'session' && msg.status === 'connected') return msg;
    }
}

/**
 * Drain messages from nextMsg() until we see the documentList reply.
 * Any interleaved presence/activity messages are silently skipped.
 */
async function waitForDocumentList(nextMsg) {
    while (true) {
        const msg = await nextMsg();
        if (msg.__closed) return msg;
        if (msg.type === 'crdt' && msg.action === 'documentList') return msg;
        // Any other message (presence pings, etc.) — keep draining.
    }
}

/**
 * Drain messages from nextMsg() until we see the documentCreated broadcast
 * matching the given title (or any documentCreated if title matching fails).
 */
async function waitForSeeded(nextMsg, channel) {
    while (true) {
        const msg = await nextMsg();
        if (msg.__closed) throw new Error('socket closed before crdt:seeded');
        if (msg.type === 'error') throw new Error(`seedDocument failed: ${msg.message ?? JSON.stringify(msg)}`);
        if (msg.type === 'crdt:seeded' && msg.channel === channel) return msg;
    }
}

async function waitForDocCreated(nextMsg, targetTitle) {
    while (true) {
        const msg = await nextMsg();
        if (msg.__closed) {
            throw new Error('Connection closed while waiting for documentCreated');
        }
        if (msg.type === 'crdt' && msg.action === 'documentCreated') {
            const docTitle = msg.document?.title ?? '';
            if (docTitle === targetTitle) {
                return msg;
            }
            // Got a documentCreated for a different title — could be a concurrent
            // create from another client. Keep draining.
        }
        // Any other message (presence pings, etc.) — keep draining.
    }
}

function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(label)), ms);
        promise.then(
            (val) => { clearTimeout(timer); resolve(val); },
            (err) => { clearTimeout(timer); reject(err); },
        );
    });
}

// ── Entry point ───────────────────────────────────────────────────────────────

main().then(() => {
    process.exit(0);
}).catch((err) => {
    log(`FATAL: ${err.message}`);
    process.exit(1);
});
