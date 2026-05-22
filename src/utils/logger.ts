// utils/logger.ts

// Dynamically resolve the ALS accessor so that the logger does NOT hard-depend
// on @connorhoehn/service-runtime at import time (keeps test isolation easy).
// If the function isn't resolvable (e.g. older pin), correlation enrichment
// simply won't fire — the logger degrades gracefully.
let _getCorrelationId: (() => string | undefined) | null = null;
try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sr = require('@connorhoehn/service-runtime') as { getCorrelationId?: () => string | undefined };
    if (typeof sr.getCorrelationId === 'function') {
        _getCorrelationId = sr.getCorrelationId;
    }
} catch (_) { /* no-op */ }

type LogLevel = 'error' | 'warn' | 'info' | 'debug';

/**
 * JSON-structured logger with correlation ID support
 */
class Logger {
    name: string;
    level: string;
    correlationId: string | null;
    levels: Record<LogLevel, number>;

    constructor(name: string, correlationId: string | null = null) {
        this.name = name;
        this.level = process.env.LOG_LEVEL || 'info';
        this.correlationId = correlationId;

        this.levels = {
            error: 0,
            warn: 1,
            info: 2,
            debug: 3
        };
    }

    shouldLog(level: LogLevel): boolean {
        return this.levels[level] <= this.levels[this.level as LogLevel];
    }

    /**
     * Create a new logger instance with a correlation ID
     * @param {string} correlationId - Correlation ID for request tracing
     * @returns {Logger} New logger instance with correlation ID
     */
    withCorrelation(correlationId: string): Logger {
        return new Logger(this.name, correlationId);
    }

    /**
     * Format log entry as JSON
     * @param {string} level - Log level
     * @param {string|object} message - Log message or object
     * @param {object} context - Optional context object
     * @returns {string} JSON-formatted log entry
     */
    formatMessage(level: string, message: any, context?: any): string {
        const logEntry: Record<string, any> = {
            timestamp: new Date().toISOString(),
            level: level,
            name: this.name,
            message: typeof message === 'string' ? message : JSON.stringify(message)
        };

        // Auto-enrich from AsyncLocalStorage request context (service-runtime
        // v0.2.4+). Falls back to the explicit correlationId field for callers
        // that still use the old withCorrelation() pattern.
        const alsCorrelationId = _getCorrelationId?.();
        const effectiveCorrelationId = alsCorrelationId ?? this.correlationId;
        if (effectiveCorrelationId) {
            logEntry.correlationId = effectiveCorrelationId;
        }

        // Add context if provided
        if (context !== undefined) {
            // Handle circular references safely
            try {
                logEntry.context = JSON.parse(JSON.stringify(context));
            } catch (error) {
                // Circular reference detected - use safe serialization
                logEntry.context = this.safeStringify(context);
            }
        }

        return JSON.stringify(logEntry);
    }

    /**
     * Safely stringify objects with circular references
     * @param {*} obj - Object to stringify
     * @returns {string} Safe string representation
     */
    safeStringify(obj: any): any {
        const seen = new WeakSet();
        return JSON.parse(JSON.stringify(obj, (key, value) => {
            if (typeof value === 'object' && value !== null) {
                if (seen.has(value)) {
                    return '[Circular]';
                }
                seen.add(value);
            }
            return value;
        }));
    }

    error(message: any, context?: any): void {
        if (this.shouldLog('error')) {
            console.error(this.formatMessage('error', message, context));
        }
    }

    warn(message: any, context?: any): void {
        if (this.shouldLog('warn')) {
            console.warn(this.formatMessage('warn', message, context));
        }
    }

    info(message: any, context?: any): void {
        if (this.shouldLog('info')) {
            console.log(this.formatMessage('info', message, context));
        }
    }

    debug(message: any, context?: any): void {
        if (this.shouldLog('debug')) {
            console.log(this.formatMessage('debug', message, context));
        }
    }
}

export = Logger;
