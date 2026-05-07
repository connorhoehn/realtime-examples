// src/pipeline-bridge/bedrock-llm-client.js
//
// FROZEN — pipeline-bridge dir is policy-frozen per
// .planning/HANDOFF-distributed-core-social-api-absorption.md
// Item 6. Bug fixes only; no new exports, no new logic.
// New cross-process surface lives in src/pipeline-relay.js.
//
// Bedrock LLM client for the gateway's PipelineModule. Implements the
// distributed-core LLMClient interface (stream method returning AsyncIterable).

'use strict';

const MODEL_ALIAS = {
  opus:   'claude-opus-4-7',
  sonnet: 'claude-sonnet-4-6',
  haiku:  'claude-haiku-4-5-20251001',
};

const MODEL_MAP = {
  'claude-opus-4-7':           'us.anthropic.claude-opus-4-20250514-v1:0',
  'claude-sonnet-4-6':         'us.anthropic.claude-sonnet-4-20250514-v1:0',
  'claude-haiku-4-5-20251001': 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
};

class BedrockLLMClient {
  stream(model, systemPrompt, userPrompt, opts = {}) {
    const { temperature, maxTokens = 1024, signal } = opts;
    const self = this;

    return {
      [Symbol.asyncIterator]: async function* () {
        if (signal && signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const { BedrockRuntimeClient, InvokeModelWithResponseStreamCommand } =
          require('@aws-sdk/client-bedrock-runtime');

        const region = process.env.PIPELINE_LLM_AWS_REGION || process.env.AWS_REGION || 'us-east-1';
        const client = new BedrockRuntimeClient({ region });

        const resolved = MODEL_ALIAS[model] || model;
        const modelId = MODEL_MAP[resolved] || resolved;

        const body = {
          anthropic_version: 'bedrock-2023-05-31',
          max_tokens: maxTokens,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
        };
        if (temperature !== undefined) body.temperature = temperature;

        const command = new InvokeModelWithResponseStreamCommand({
          modelId,
          body: JSON.stringify(body),
          contentType: 'application/json',
          accept: 'application/json',
        });

        const response = await client.send(command);

        let fullResponse = '';
        let tokensIn = 0;
        let tokensOut = 0;

        if (response.body) {
          for await (const chunk of response.body) {
            if (signal && signal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }

            if (chunk.chunk && chunk.chunk.bytes) {
              const decoded = JSON.parse(
                Buffer.from(chunk.chunk.bytes).toString('utf8'),
              );

              if (decoded.type === 'content_block_delta') {
                const delta = decoded.delta;
                if (delta && delta.type === 'text_delta' && typeof delta.text === 'string') {
                  const token = delta.text;
                  fullResponse += token;
                  yield { done: false, token };
                }
              }

              if (decoded.type === 'message_delta') {
                const usage = decoded.usage;
                if (usage && typeof usage.output_tokens === 'number') tokensOut = usage.output_tokens;
              }

              if (decoded.type === 'message_start') {
                const message = decoded.message;
                const usage = message && message.usage;
                if (usage && typeof usage.input_tokens === 'number') tokensIn = usage.input_tokens;
              }
            }
          }
        }

        if (tokensIn === 0) tokensIn = Math.max(1, Math.round(userPrompt.length / 4));
        if (tokensOut === 0) tokensOut = Math.max(1, Math.round(fullResponse.length / 4));

        yield { done: true, response: fullResponse, tokensIn, tokensOut };
      },
    };
  }
}

module.exports = { BedrockLLMClient };
