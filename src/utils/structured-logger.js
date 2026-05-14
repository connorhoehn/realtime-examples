/**
 * Structured JSON logger (pino) for the websocket-gateway service.
 *
 * Thin wrapper around `@connorhoehn/service-runtime`'s `createLogger`
 * so the gateway shares the platform-wide pino-pretty dev-mode + ISO
 * timestamps + base service field convention. Adoption parallels
 * platform-api/src/lib/logger.ts (Block 0 graduation — same lib, same shape).
 *
 * Usage unchanged for callers:
 *   const log = require('./structured-logger');
 *   const reqLog = log.withContext({ correlationId, userId });
 *   reqLog.info({ action: 'trigger.create' }, 'pipeline triggered');
 *
 * Configuration (read by createLogger from process.env):
 *   - WSG_SERVICE_NAME (default: 'gateway')
 *   - LOG_LEVEL        (default: 'info')
 *   - NODE_ENV=development → pino-pretty if installed, else plain JSON
 */

const { createLogger } = require('@connorhoehn/service-runtime');

const serviceName = process.env.WSG_SERVICE_NAME || 'gateway';

const logger = createLogger({ service: serviceName });

/**
 * Returns a child logger with the given fields bound to every log line.
 * Handy for per-request loggers carrying correlationId, runId, userId, etc.
 *
 * @param {Record<string, unknown>} ctx
 * @returns {import('pino').Logger}
 */
logger.withContext = function withContext(ctx) {
  return logger.child(ctx);
};

module.exports = logger;
