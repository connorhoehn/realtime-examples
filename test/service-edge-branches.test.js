// test/service-edge-branches.test.js
//
// Pins uncovered branches in service and utility files:
//
// utils/logger.ts
//   52  — cond-expr: message is not a string → JSON.stringify(message)
//   93  — if (this.shouldLog('error')) false → level set too high
//   99  — if (this.shouldLog('warn')) false → level 'error' suppresses warn
//
// Note: DocumentEventsService edge-branch coverage moved to
// realtime-modules' own test suite when the WS subscribe/unsubscribe
// surface was lifted out of gateway (Wave 2 gateway-side swap).

'use strict';

// ── Logger ────────────────────────────────────────────────────────────────────

describe('Logger — edge branches', () => {
  const Logger = require('../src/utils/logger');
  const consoleSpy = {};

  beforeEach(() => {
    consoleSpy.error = jest.spyOn(console, 'error').mockImplementation(() => {});
    consoleSpy.warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    consoleSpy.error.mockRestore();
    consoleSpy.warn.mockRestore();
  });

  test('formatMessage: non-string message hits JSON.stringify branch (line 52 false)', () => {
    const logger = new Logger('test');
    const out = logger.formatMessage('info', { foo: 'bar' });
    const parsed = JSON.parse(out);
    expect(parsed.message).toBe('{"foo":"bar"}');
  });

  test('error() is suppressed when level makes shouldLog false (line 93 false)', () => {
    const logger = new Logger('test');
    logger.level = 'nonexistent'; // levels['nonexistent'] = undefined → 0 <= undefined = false
    logger.error('should be suppressed');
    expect(consoleSpy.error).not.toHaveBeenCalled();
  });

  test('warn() is suppressed when level is error (line 99 false)', () => {
    const logger = new Logger('test');
    logger.level = 'error'; // levels['warn']=1, levels['error']=0 → 1 <= 0 = false
    logger.warn('should be suppressed');
    expect(consoleSpy.warn).not.toHaveBeenCalled();
  });
});
