import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createConsoleSink } from './console-sink';

function setup() {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const console = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const onError = vi.fn();
  const write = createConsoleSink({ console, stdout, stderr, onError });
  return { stdout, stderr, console, onError, write };
}

describe('console output failure isolation', () => {
  it('keeps synchronous EPIPE local and leaves stderr usable', () => {
    const sink = setup();
    const error = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    sink.console.log.mockImplementation(() => { throw error; });

    expect(() => sink.write('info', ['closing one window'])).not.toThrow();
    sink.write('info', ['another window remains open']);
    sink.write('warn', ['warning']);

    expect(sink.console.log).toHaveBeenCalledTimes(1);
    expect(sink.onError).toHaveBeenCalledExactlyOnceWith('stdout', error);
    expect(sink.console.warn).toHaveBeenCalledExactlyOnceWith('warning');
  });

  it.each(['stdout', 'stderr'] as const)('handles asynchronous %s errors without an uncaught exception', (stream) => {
    const sink = setup();
    const error = new Error('pipe closed asynchronously');
    const level = stream === 'stdout' ? 'info' : 'error';
    expect(() => sink[stream].emit('error', error)).not.toThrow();
    expect(() => sink[stream].emit('error', error)).not.toThrow();
    sink.write(level, ['later output']);

    expect(sink.onError).toHaveBeenCalledExactlyOnceWith(stream, error);
    expect(sink.console.log).not.toHaveBeenCalled();
    expect(sink.console.error).not.toHaveBeenCalled();
  });

  it('returns normally when both output and failure reporting fail', () => {
    const sink = setup();
    sink.console.error.mockImplementation(() => { throw new Error('closed stderr'); });
    sink.onError.mockImplementation(() => { throw new Error('unwritable file sink'); });
    expect(() => sink.write('error', ['shutdown'])).not.toThrow();
    expect(() => sink.stderr.emit('error', new Error('closed stderr'))).not.toThrow();
  });

  it('does not intercept errors from unrelated emitters', () => {
    setup();
    const unrelated = new EventEmitter();
    const error = new Error('backend failure');
    expect(() => unrelated.emit('error', error)).toThrow(error);
  });
});
