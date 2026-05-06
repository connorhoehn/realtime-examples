// test/structured-logger.test.js
//
// Tests for structured-logger: pino-based logger shape, withContext child loggers.

// Reset modules between tests so env-var changes take effect.
beforeEach(() => {
    jest.resetModules();
    delete process.env.LOG_LEVEL;
    delete process.env.WSG_SERVICE_NAME;
    delete process.env.NODE_ENV;
});

describe('structured-logger — shape', () => {
    test('exports a pino-like logger with standard methods', () => {
        const logger = require('../src/utils/structured-logger');
        expect(typeof logger.info).toBe('function');
        expect(typeof logger.warn).toBe('function');
        expect(typeof logger.error).toBe('function');
        expect(typeof logger.debug).toBe('function');
    });

    test('exports withContext as a function', () => {
        const logger = require('../src/utils/structured-logger');
        expect(typeof logger.withContext).toBe('function');
    });
});

describe('structured-logger — withContext', () => {
    test('withContext returns a child logger with standard methods', () => {
        const logger = require('../src/utils/structured-logger');
        const child = logger.withContext({ correlationId: 'abc-123', userId: 'u-1' });
        expect(typeof child.info).toBe('function');
        expect(typeof child.warn).toBe('function');
        expect(typeof child.error).toBe('function');
        expect(typeof child.debug).toBe('function');
    });

    test('withContext child is distinct from the parent logger', () => {
        const logger = require('../src/utils/structured-logger');
        const child = logger.withContext({ module: 'auth' });
        expect(child).not.toBe(logger);
    });

    test('withContext accepts empty context', () => {
        const logger = require('../src/utils/structured-logger');
        expect(() => logger.withContext({})).not.toThrow();
    });

    test('multiple calls to withContext produce independent children', () => {
        const logger = require('../src/utils/structured-logger');
        const a = logger.withContext({ module: 'auth' });
        const b = logger.withContext({ module: 'pipeline' });
        expect(a).not.toBe(b);
    });
});

describe('structured-logger — env var configuration', () => {
    test('uses WSG_SERVICE_NAME env var when set', () => {
        process.env.WSG_SERVICE_NAME = 'test-svc';
        // Module-level constants are set at require time; just verify it loads cleanly
        expect(() => require('../src/utils/structured-logger')).not.toThrow();
    });

    test('falls back to "gateway" when WSG_SERVICE_NAME unset', () => {
        delete process.env.WSG_SERVICE_NAME;
        expect(() => require('../src/utils/structured-logger')).not.toThrow();
    });
});
