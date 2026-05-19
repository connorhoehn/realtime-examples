// observability/tracing-helpers.ts
//
// Thin wrappers over @opentelemetry/api that the pipeline path uses to
// produce manual spans and to propagate W3C traceparent through the WS
// frame layer. Centralised here so call sites stay readable and so we can
// no-op gracefully when OTel is disabled (e.g. tests).
//
// The OTel API package always loads — when no SDK is active it returns a
// no-op tracer + propagator, so callers don't need to null-check.

import {
  trace,
  context,
  SpanStatusCode,
  propagation,
  Span,
  Context,
} from '@opentelemetry/api';

const TRACER_NAME = 'websocket-gateway';

/**
 * Run `fn` inside a span named `name`. On exception, marks the span as
 * ERROR with the exception message before re-throwing. Returns whatever
 * `fn` returns (sync or async).
 */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const tracer = trace.getTracer(TRACER_NAME);
  return tracer.startActiveSpan(name, async (span) => {
    try {
      for (const [k, v] of Object.entries(attributes)) {
        if (v !== undefined) {
          span.setAttribute(k, v as string | number | boolean);
        }
      }
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err: any) {
      span.recordException(err);
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err?.message ?? String(err),
      });
      throw err;
    } finally {
      span.end();
    }
  });
}

/**
 * Inject the current span context (or the provided one) into a flat string
 * carrier suitable for embedding into a WS frame as the `traceparent` field.
 *
 * Returns `null` when there is no active span context — call sites should
 * skip setting the field rather than emit an empty string.
 */
export function injectTraceparent(ctx?: Context): { traceparent?: string; tracestate?: string } | null {
  const active = ctx ?? context.active();
  const carrier: Record<string, string> = {};
  propagation.inject(active, carrier, {
    set: (c, key, value) => {
      c[key.toLowerCase()] = String(value);
    },
  });
  if (!carrier.traceparent) return null;
  const out: { traceparent?: string; tracestate?: string } = { traceparent: carrier.traceparent };
  if (carrier.tracestate) out.tracestate = carrier.tracestate;
  return out;
}

/**
 * Re-export the OTel context module so callers can capture the active
 * context at emit-time (e.g. to attach to events that fan out later).
 */
export { context, trace };
