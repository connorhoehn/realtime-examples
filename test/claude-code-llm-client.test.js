// test/claude-code-llm-client.test.js
//
// Tests for ClaudeCodeLLMClient: model alias resolution, spawn arg shape,
// pre-abort signal, stream_event/assistant/result event parsing, char/4
// token fallback, and non-zero exit error.

jest.mock('node:child_process');

const { spawn } = require('node:child_process');
const { ClaudeCodeLLMClient } = require('../src/pipeline-bridge/claude-code-llm-client');

function jsonLine(obj) {
    return JSON.stringify(obj);
}

function makeChild(stdoutLines = [], exitCode = 0) {
    let _exitHandler = null;
    const child = {
        stdout: {
            [Symbol.asyncIterator]: async function* () {
                for (const line of stdoutLines) yield Buffer.from(line + '\n');
                child.exitCode = exitCode;
                if (_exitHandler) _exitHandler(exitCode, null);
            },
        },
        stderr: { on: jest.fn() },
        exitCode: null,
        signalCode: null,
        kill: jest.fn(),
        on(event, handler) {
            if (event === 'exit') _exitHandler = handler;
            return this;
        },
    };
    return child;
}

async function collect(iterable) {
    const items = [];
    for await (const item of iterable) items.push(item);
    return items;
}

beforeEach(() => jest.clearAllMocks());

// ─── model resolution ─────────────────────────────────────────────────────────

describe('ClaudeCodeLLMClient — model resolution', () => {
    test('"opus" resolves to Bedrock cross-region profile ID in --model arg', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('opus', '', 'hi'));
        const args = spawn.mock.calls[0][1];
        expect(args[args.indexOf('--model') + 1]).toBe('us.anthropic.claude-opus-4-20250514-v1:0');
    });

    test('"sonnet" resolves to Bedrock profile ID', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        const args = spawn.mock.calls[0][1];
        expect(args[args.indexOf('--model') + 1]).toBe('us.anthropic.claude-sonnet-4-20250514-v1:0');
    });

    test('"haiku" resolves to Bedrock profile ID', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('haiku', '', 'hi'));
        const args = spawn.mock.calls[0][1];
        expect(args[args.indexOf('--model') + 1]).toBe('us.anthropic.claude-haiku-4-5-20251001-v1:0');
    });

    test('unknown model string is passed through as-is', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('my-custom-model', '', 'hi'));
        const args = spawn.mock.calls[0][1];
        expect(args[args.indexOf('--model') + 1]).toBe('my-custom-model');
    });
});

// ─── pre-abort signal ─────────────────────────────────────────────────────────

describe('ClaudeCodeLLMClient — pre-abort signal', () => {
    test('throws AbortError without spawning when signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(
            collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi', { signal: controller.signal })),
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(spawn).not.toHaveBeenCalled();
    });
});

// ─── spawn args ───────────────────────────────────────────────────────────────

describe('ClaudeCodeLLMClient — spawn args', () => {
    test('includes --append-system-prompt when systemPrompt is non-empty', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('sonnet', 'Be concise', 'hi'));
        const args = spawn.mock.calls[0][1];
        const idx = args.indexOf('--append-system-prompt');
        expect(idx).toBeGreaterThan(-1);
        expect(args[idx + 1]).toBe('Be concise');
    });

    test('omits --append-system-prompt when systemPrompt is empty', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        expect(spawn.mock.calls[0][1]).not.toContain('--append-system-prompt');
    });

    test('omits --append-system-prompt when systemPrompt is whitespace-only', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('sonnet', '   ', 'hi'));
        expect(spawn.mock.calls[0][1]).not.toContain('--append-system-prompt');
    });

    test('omits --model when model is empty string', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('', '', 'hi'));
        expect(spawn.mock.calls[0][1]).not.toContain('--model');
    });

    test('userPrompt is the last argument', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'my prompt'));
        const args = spawn.mock.calls[0][1];
        expect(args[args.length - 1]).toBe('my prompt');
    });
});

// ─── event parsing ────────────────────────────────────────────────────────────

describe('ClaudeCodeLLMClient — event parsing', () => {
    test('stream_event content_block_delta yields token chunks', async () => {
        const lines = [
            jsonLine({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } }),
            jsonLine({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: ' world' } } }),
        ];
        spawn.mockReturnValue(makeChild(lines, 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        const tokens = items.filter((i) => !i.done);
        expect(tokens).toHaveLength(2);
        expect(tokens[0].token).toBe('Hello');
        expect(tokens[1].token).toBe(' world');
    });

    test('final done chunk assembles full response from stream_events', async () => {
        const lines = [
            jsonLine({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Foo' } } }),
            jsonLine({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Bar' } } }),
        ];
        spawn.mockReturnValue(makeChild(lines, 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        expect(items.find((i) => i.done).response).toBe('FooBar');
    });

    test('assistant type yields content blocks when fullResponse is empty', async () => {
        const lines = [
            jsonLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'From assistant' }] } }),
        ];
        spawn.mockReturnValue(makeChild(lines, 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        const tokens = items.filter((i) => !i.done);
        expect(tokens).toHaveLength(1);
        expect(tokens[0].token).toBe('From assistant');
    });

    test('assistant type is skipped when stream_event already populated fullResponse', async () => {
        const lines = [
            jsonLine({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'streaming' } } }),
            jsonLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'fallback' }] } }),
        ];
        spawn.mockReturnValue(makeChild(lines, 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        const tokens = items.filter((i) => !i.done);
        expect(tokens).toHaveLength(1);
        expect(tokens[0].token).toBe('streaming');
    });

    test('result type extracts tokensIn and tokensOut from usage', async () => {
        const lines = [
            jsonLine({ type: 'result', usage: { input_tokens: 42, output_tokens: 99 } }),
        ];
        spawn.mockReturnValue(makeChild(lines, 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        const fin = items.find((i) => i.done);
        expect(fin.tokensIn).toBe(42);
        expect(fin.tokensOut).toBe(99);
    });

    test('result type uses evt.result as fallback response when fullResponse is empty', async () => {
        const lines = [
            jsonLine({ type: 'result', result: 'the answer', usage: { input_tokens: 5, output_tokens: 10 } }),
        ];
        spawn.mockReturnValue(makeChild(lines, 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        expect(items.find((i) => i.done).response).toBe('the answer');
    });

    test('blank lines and unparseable JSON are silently skipped', async () => {
        const lines = ['   ', 'not json at all', jsonLine({ type: 'result', usage: {} })];
        spawn.mockReturnValue(makeChild(lines, 0));
        await expect(collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'))).resolves.toBeDefined();
    });
});

// ─── token counting fallback ──────────────────────────────────────────────────

describe('ClaudeCodeLLMClient — token counting fallback', () => {
    test('falls back to char/4 for tokensIn when no result usage', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'x'.repeat(100)));
        expect(items.find((i) => i.done).tokensIn).toBe(25);
    });

    test('tokensIn fallback minimum is 1 for empty prompt', async () => {
        spawn.mockReturnValue(makeChild([], 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', ''));
        expect(items.find((i) => i.done).tokensIn).toBe(1);
    });

    test('falls back to char/4 for tokensOut from response length', async () => {
        const lines = [
            jsonLine({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x'.repeat(40) } } }),
        ];
        spawn.mockReturnValue(makeChild(lines, 0));
        const items = await collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi'));
        expect(items.find((i) => i.done).tokensOut).toBe(10);
    });
});

// ─── non-zero exit code ───────────────────────────────────────────────────────

describe('ClaudeCodeLLMClient — non-zero exit', () => {
    test('throws error containing exit code and stderr text', async () => {
        const child = makeChild([], 1);
        child.stderr.on = jest.fn((event, handler) => {
            if (event === 'data') handler(Buffer.from('something failed'));
        });
        spawn.mockReturnValue(child);
        await expect(
            collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi')),
        ).rejects.toThrow('claude exited 1: something failed');
    });

    test('error message includes "(no stderr)" when stderr is empty', async () => {
        spawn.mockReturnValue(makeChild([], 2));
        await expect(
            collect(new ClaudeCodeLLMClient().stream('sonnet', '', 'hi')),
        ).rejects.toThrow('claude exited 2: (no stderr)');
    });
});
