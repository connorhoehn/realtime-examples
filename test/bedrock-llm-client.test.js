// test/bedrock-llm-client.test.js
//
// Tests for BedrockLLMClient: model alias resolution, Bedrock profile ID
// mapping, pre-abort signal, content_block_delta token yields, message_start /
// message_delta token extraction, char/4 fallback, and request body shape.

jest.mock('@aws-sdk/client-bedrock-runtime', () => ({
    BedrockRuntimeClient: jest.fn(),
    InvokeModelWithResponseStreamCommand: jest.fn((p) => p),
}), { virtual: true });

const { BedrockRuntimeClient, InvokeModelWithResponseStreamCommand } = require('@aws-sdk/client-bedrock-runtime');
const { BedrockLLMClient } = require('../src/pipeline-bridge/bedrock-llm-client');

const mockSend = jest.fn();

beforeEach(() => {
    jest.clearAllMocks();
    BedrockRuntimeClient.mockImplementation(() => ({ send: mockSend }));
});

function makeChunk(obj) {
    return { chunk: { bytes: Buffer.from(JSON.stringify(obj)) } };
}

async function* bodyStream(chunks) {
    for (const chunk of chunks) yield chunk;
}

async function collect(iterable) {
    const items = [];
    for await (const item of iterable) items.push(item);
    return items;
}

// ─── model resolution ─────────────────────────────────────────────────────────

describe('BedrockLLMClient — model resolution', () => {
    test('"opus" alias resolves to Bedrock profile ID', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('opus', '', 'hi'));
        const { modelId } = InvokeModelWithResponseStreamCommand.mock.calls[0][0];
        expect(modelId).toBe('us.anthropic.claude-opus-4-20250514-v1:0');
    });

    test('"sonnet" alias resolves to Bedrock profile ID', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        const { modelId } = InvokeModelWithResponseStreamCommand.mock.calls[0][0];
        expect(modelId).toBe('us.anthropic.claude-sonnet-4-20250514-v1:0');
    });

    test('"haiku" alias resolves to Bedrock profile ID', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('haiku', '', 'hi'));
        const { modelId } = InvokeModelWithResponseStreamCommand.mock.calls[0][0];
        expect(modelId).toBe('us.anthropic.claude-haiku-4-5-20251001-v1:0');
    });

    test('canonical model name bypasses alias lookup', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('claude-sonnet-4-6', '', 'hi'));
        const { modelId } = InvokeModelWithResponseStreamCommand.mock.calls[0][0];
        expect(modelId).toBe('us.anthropic.claude-sonnet-4-20250514-v1:0');
    });

    test('unknown model string is passed through as-is', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('my-custom-model', '', 'hi'));
        const { modelId } = InvokeModelWithResponseStreamCommand.mock.calls[0][0];
        expect(modelId).toBe('my-custom-model');
    });
});

// ─── pre-abort signal ─────────────────────────────────────────────────────────

describe('BedrockLLMClient — pre-abort signal', () => {
    test('throws AbortError immediately when signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(
            collect(new BedrockLLMClient().stream('sonnet', '', 'hi', { signal: controller.signal })),
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(mockSend).not.toHaveBeenCalled();
    });

    test('does not throw when signal is not aborted', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        const controller = new AbortController();
        await expect(
            collect(new BedrockLLMClient().stream('sonnet', '', 'hi', { signal: controller.signal })),
        ).resolves.toBeDefined();
    });
});

// ─── content_block_delta yields ───────────────────────────────────────────────

describe('BedrockLLMClient — content_block_delta', () => {
    test('yields one {done:false, token} per text_delta chunk', async () => {
        mockSend.mockResolvedValue({
            body: bodyStream([
                makeChunk({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } }),
                makeChunk({ type: 'content_block_delta', delta: { type: 'text_delta', text: ' world' } }),
            ]),
        });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        const tokens = items.filter((i) => !i.done);
        expect(tokens).toHaveLength(2);
        expect(tokens[0].token).toBe('Hello');
        expect(tokens[1].token).toBe(' world');
    });

    test('final done chunk has fully assembled response text', async () => {
        mockSend.mockResolvedValue({
            body: bodyStream([
                makeChunk({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Foo' } }),
                makeChunk({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Bar' } }),
            ]),
        });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        expect(items.find((i) => i.done).response).toBe('FooBar');
    });

    test('non-text_delta content_block_delta does not yield a token', async () => {
        mockSend.mockResolvedValue({
            body: bodyStream([
                makeChunk({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{}' } }),
            ]),
        });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        expect(items.filter((i) => !i.done)).toHaveLength(0);
    });

    test('chunks without chunk.chunk.bytes are silently skipped', async () => {
        async function* weirdStream() {
            yield { chunk: null };
            yield {};
        }
        mockSend.mockResolvedValue({ body: weirdStream() });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        expect(items.filter((i) => !i.done)).toHaveLength(0);
    });

    test('null response.body yields only the done chunk', async () => {
        mockSend.mockResolvedValue({ body: null });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        expect(items).toHaveLength(1);
        expect(items[0].done).toBe(true);
    });
});

// ─── token counting ───────────────────────────────────────────────────────────

describe('BedrockLLMClient — token counting', () => {
    test('reads tokensIn from message_start usage', async () => {
        mockSend.mockResolvedValue({
            body: bodyStream([
                makeChunk({ type: 'message_start', message: { usage: { input_tokens: 42 } } }),
            ]),
        });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        expect(items.find((i) => i.done).tokensIn).toBe(42);
    });

    test('reads tokensOut from message_delta usage', async () => {
        mockSend.mockResolvedValue({
            body: bodyStream([
                makeChunk({ type: 'message_start', message: { usage: { input_tokens: 10 } } }),
                makeChunk({ type: 'message_delta', usage: { output_tokens: 99 } }),
            ]),
        });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        const fin = items.find((i) => i.done);
        expect(fin.tokensIn).toBe(10);
        expect(fin.tokensOut).toBe(99);
    });

    test('falls back to char/4 for tokensIn when usage absent', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        const prompt = 'x'.repeat(100); // 100 chars → 25 tokens
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', prompt));
        expect(items.find((i) => i.done).tokensIn).toBe(25);
    });

    test('falls back to char/4 for tokensOut from response text', async () => {
        mockSend.mockResolvedValue({
            body: bodyStream([
                makeChunk({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x'.repeat(40) } }),
            ]),
        });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        expect(items.find((i) => i.done).tokensOut).toBe(10);
    });

    test('tokensIn fallback minimum is 1 for empty prompt', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', ''));
        expect(items.find((i) => i.done).tokensIn).toBe(1);
    });

    test('tokensOut fallback minimum is 1 for empty response', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        const items = await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        expect(items.find((i) => i.done).tokensOut).toBe(1);
    });
});

// ─── request body ─────────────────────────────────────────────────────────────

describe('BedrockLLMClient — request body', () => {
    test('includes temperature when provided', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('sonnet', 'sys', 'user msg', { temperature: 0.7 }));
        const body = JSON.parse(InvokeModelWithResponseStreamCommand.mock.calls[0][0].body);
        expect(body.temperature).toBe(0.7);
        expect(body.system).toBe('sys');
        expect(body.messages[0]).toEqual({ role: 'user', content: 'user msg' });
    });

    test('omits temperature when not provided', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        const body = JSON.parse(InvokeModelWithResponseStreamCommand.mock.calls[0][0].body);
        expect(body.temperature).toBeUndefined();
    });

    test('uses provided maxTokens', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('sonnet', '', 'hi', { maxTokens: 512 }));
        const body = JSON.parse(InvokeModelWithResponseStreamCommand.mock.calls[0][0].body);
        expect(body.max_tokens).toBe(512);
    });

    test('defaults maxTokens to 1024', async () => {
        mockSend.mockResolvedValue({ body: bodyStream([]) });
        await collect(new BedrockLLMClient().stream('sonnet', '', 'hi'));
        const body = JSON.parse(InvokeModelWithResponseStreamCommand.mock.calls[0][0].body);
        expect(body.max_tokens).toBe(1024);
    });
});
