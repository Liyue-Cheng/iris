import { EventEmitter } from 'node:events';
import type { IPty } from 'node-pty';
import { describe, expect, it, vi } from 'vitest';
import { observePtyErrors } from './pty-errors';

describe('node-pty stream errors', () => {
  it('observes output and Windows input errors without exposing late errors to the main process', () => {
    const output = new EventEmitter();
    const input = new EventEmitter();
    const pty = Object.assign(output, { _agent: { inSocket: input } }) as unknown as IPty;
    const fail = vi.fn();
    observePtyErrors(pty, fail);
    const error = Object.assign(new Error('pipe closed'), { code: 'EPIPE' });
    expect(() => input.emit('error', error)).not.toThrow();
    expect(fail).toHaveBeenCalledWith(error);
    expect(() => output.emit('error', error)).not.toThrow();
    expect(fail).toHaveBeenCalledOnce();
  });

  it('allows node-pty normal output exit and retry signals', () => {
    const output = new EventEmitter();
    const fail = vi.fn();
    observePtyErrors(output as unknown as IPty, fail);
    for (const code of ['EAGAIN', 'EIO', 'errno 5']) output.emit('error', Object.assign(new Error(code), { code }));
    expect(fail).not.toHaveBeenCalled();
    const error = Object.assign(new Error('read failure'), { code: 'EPROTO' });
    output.emit('error', error);
    expect(fail).toHaveBeenCalledWith(error);
  });
});
