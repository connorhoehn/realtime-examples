// src/pipeline-bridge/claude-code-llm-client.js
//
// FROZEN — pipeline-bridge dir is policy-frozen per
// .planning/HANDOFF-distributed-core-social-api-absorption.md
// Item 6. Bug fixes only; no new exports, no new logic.
// New cross-process surface lives in src/pipeline-relay.js.
//
// Claude Code CLI subprocess provider for the gateway's PipelineModule.
// Shells out to `claude -p` using the operator's existing CLI session.

'use strict';

const { spawn } = require('node:child_process');

const CLAUDE_BIN = process.env.CLAUDE_CLI_PATH || 'claude';
const KILL_GRACE_MS = 500;

const MODEL_ALIAS = {
  opus:   'us.anthropic.claude-opus-4-20250514-v1:0',
  sonnet: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
  haiku:  'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  'claude-opus-4-7':           'us.anthropic.claude-opus-4-20250514-v1:0',
  'claude-sonnet-4-6':         'us.anthropic.claude-sonnet-4-20250514-v1:0',
  'claude-haiku-4-5-20251001': 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
};

class ClaudeCodeLLMClient {
  stream(model, systemPrompt, userPrompt, opts = {}) {
    const { signal } = opts;

    return {
      [Symbol.asyncIterator]: async function* () {
        if (signal && signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const args = [
          '-p',
          '--bare',
          '--output-format', 'stream-json',
          '--include-partial-messages',
          '--no-session-persistence',
          '--verbose',
        ];
        if (systemPrompt && systemPrompt.trim()) {
          args.push('--append-system-prompt', systemPrompt);
        }
        if (model && model.trim()) {
          args.push('--model', MODEL_ALIAS[model] || model);
        }
        args.push(userPrompt);

        const child = spawn(CLAUDE_BIN, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        const onAbort = () => {
          child.kill('SIGTERM');
          setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* already gone */ } }, KILL_GRACE_MS);
        };
        if (signal) signal.addEventListener('abort', onAbort);

        const stderrChunks = [];
        child.stderr.on('data', (b) => stderrChunks.push(b));

        const exitPromise = new Promise((resolve) => {
          child.on('exit', (code, sig) => resolve({ code, sig }));
        });

        let fullResponse = '';
        let tokensIn = 0;
        let tokensOut = 0;
        let buffer = '';

        try {
          for await (const chunk of child.stdout) {
            if (signal && signal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            buffer += chunk.toString('utf8');
            let nl = buffer.indexOf('\n');
            while (nl !== -1) {
              const line = buffer.slice(0, nl);
              buffer = buffer.slice(nl + 1);
              nl = buffer.indexOf('\n');
              if (!line.trim()) continue;

              let evt;
              try {
                evt = JSON.parse(line);
              } catch (e) {
                continue;
              }

              const type = evt.type;

              if (type === 'stream_event') {
                const event = evt.event;
                if (event && event.type === 'content_block_delta') {
                  const delta = event.delta;
                  if (delta && delta.type === 'text_delta' && typeof delta.text === 'string') {
                    const token = delta.text;
                    fullResponse += token;
                    yield { done: false, token };
                  }
                }
              } else if (type === 'assistant') {
                if (fullResponse === '') {
                  const message = evt.message;
                  const content = message && message.content;
                  if (Array.isArray(content)) {
                    for (const block of content) {
                      if (block.type === 'text' && typeof block.text === 'string') {
                        const token = block.text;
                        fullResponse += token;
                        yield { done: false, token };
                      }
                    }
                  }
                }
              } else if (type === 'result') {
                const usage = evt.usage;
                if (usage && typeof usage.input_tokens === 'number') tokensIn = usage.input_tokens;
                if (usage && typeof usage.output_tokens === 'number') tokensOut = usage.output_tokens;
                if (typeof evt.result === 'string' && fullResponse === '') {
                  fullResponse = evt.result;
                }
              }
            }
          }

          const { code } = await exitPromise;
          if (code !== 0 && !(signal && signal.aborted)) {
            const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
            throw new Error(`claude exited ${code}: ${stderr || '(no stderr)'}`);
          }
        } finally {
          if (signal) signal.removeEventListener('abort', onAbort);
          if (child.exitCode === null && child.signalCode === null) {
            try { child.kill('SIGTERM'); } catch (e) { /* already exited */ }
          }
        }

        if (tokensIn === 0) tokensIn = Math.max(1, Math.round(userPrompt.length / 4));
        if (tokensOut === 0) tokensOut = Math.max(1, Math.round(fullResponse.length / 4));

        yield { done: true, response: fullResponse, tokensIn, tokensOut };
      },
    };
  }
}

module.exports = { ClaudeCodeLLMClient };
