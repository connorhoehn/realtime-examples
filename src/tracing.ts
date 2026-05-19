// OpenTelemetry tracing bootstrap.
//
// Must be initialized BEFORE any other application imports so that
// auto-instrumentation can monkey-patch http, express, etc. before they
// are required by the rest of the codebase.
//
// Env:
//   OTEL_TRACING_DISABLED=true      → skip entirely (no-op shutdown)
//   OTEL_SERVICE_NAME / SERVICE_NAME → service.name attribute
//                                     (default: websocket-gateway)
//   OTEL_EXPORTER_OTLP_ENDPOINT     → OTLP HTTP collector base URL
//                                     (default: http://localhost:4318)
//
// Tracing is also auto-disabled when NODE_ENV === 'test' to avoid the SDK
// background timers / OTLP exporter retries holding jest workers open. Tests
// that explicitly want to exercise the bootstrap can clear NODE_ENV or set
// OTEL_TRACING_DISABLED=false.

import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';

export type TracingShutdown = () => Promise<void>;

const NOOP_SHUTDOWN: TracingShutdown = async () => {
  /* no tracing active */
};

export function start(): TracingShutdown {
  // Explicit opt-out wins.
  if (process.env.OTEL_TRACING_DISABLED === 'true') {
    return NOOP_SHUTDOWN;
  }
  // Default-off under jest unless caller explicitly opted in.
  if (process.env.NODE_ENV === 'test' && process.env.OTEL_TRACING_DISABLED !== 'false') {
    return NOOP_SHUTDOWN;
  }

  const serviceName =
    process.env.OTEL_SERVICE_NAME ?? process.env.SERVICE_NAME ?? 'websocket-gateway';
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://localhost:4318';

  // OTLPTraceExporter expects the traces signal URL. The OTLP HTTP convention
  // is `${base}/v1/traces`; the SDK also picks this up from the env var
  // OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, but we wire it explicitly for clarity.
  const traceExporter = new OTLPTraceExporter({
    url: `${endpoint.replace(/\/$/, '')}/v1/traces`,
  });

  // Service name is conventionally set via env so resource detection picks it up.
  if (!process.env.OTEL_SERVICE_NAME) {
    process.env.OTEL_SERVICE_NAME = serviceName;
  }

  const sdk = new NodeSDK({
    traceExporter,
    instrumentations: [getNodeAutoInstrumentations()],
  });

  try {
    sdk.start();
    // Use console here — the structured logger pulls in the rest of the app,
    // which would defeat the "tracing initialised before everything else" rule.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        level: 'info',
        msg: 'OpenTelemetry started',
        serviceName,
        endpoint,
      }),
    );
  } catch (err: any) {
    // eslint-disable-next-line no-console
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'OpenTelemetry failed to start',
        error: err?.message ?? String(err),
      }),
    );
    return NOOP_SHUTDOWN;
  }

  return async () => {
    try {
      await sdk.shutdown();
    } catch (err: any) {
      // eslint-disable-next-line no-console
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'tracing shutdown failed',
          error: err?.message ?? String(err),
        }),
      );
    }
  };
}

// Auto-start on first import. Mirrors platform-api's pattern where
// `import './tracing';` at the top of the entrypoint is enough to boot
// OTel before HTTP/Express are require()'d.
const _tracingShutdown = start();

export { _tracingShutdown as tracingShutdown };
