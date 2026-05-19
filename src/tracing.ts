// OpenTelemetry tracing bootstrap — thin wrapper around DC's startTracing.
//
// Must be imported BEFORE any other application module so auto-instrumentation
// can monkey-patch http/express/etc. at require time.
//
// Env contract (preserved from local NodeSDK implementation):
//   OTEL_TRACING_DISABLED=true      → skip entirely (no-op shutdown)
//   OTEL_SERVICE_NAME / SERVICE_NAME → service.name attribute
//                                     (default: websocket-gateway)
//   OTEL_EXPORTER_OTLP_ENDPOINT     → OTLP HTTP collector base URL
//                                     (default: http://localhost:4318)
// Tracing is also auto-disabled when NODE_ENV === 'test' unless
// OTEL_TRACING_DISABLED=false is set.

import { startTracing, type TracingBootstrap } from 'distributed-core';

export type TracingShutdown = () => Promise<void>;

// Bridge the SERVICE_NAME (no OTEL_ prefix) fallback that DC doesn't honor.
const serviceName =
  process.env.OTEL_SERVICE_NAME ?? process.env.SERVICE_NAME ?? 'websocket-gateway';

export function start(): TracingShutdown {
  const bootstrap: TracingBootstrap = startTracing({
    serviceName,
    defaultEndpoint: 'http://localhost:4318',
  });
  return bootstrap.shutdown;
}

// Auto-start on first import — many files import this module for the side effect.
export const tracingShutdown: TracingShutdown = start();
