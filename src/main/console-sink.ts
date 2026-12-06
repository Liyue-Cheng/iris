export type LogLevel = 'info' | 'warn' | 'error';

interface OutputStream {
  on(event: 'error', listener: (error: unknown) => void): unknown;
}

/**
 * A launcher can close its stdout/stderr pipe while Iris keeps running. Node
 * reports that either from console.write itself or later as a stream error.
 * Keep those failures at the output boundary, without handling unrelated
 * process exceptions. The caller's file sink remains independent.
 */
export function createConsoleSink(options: {
  console: Pick<Console, 'log' | 'warn' | 'error'>;
  stdout: OutputStream;
  stderr: OutputStream;
  onError: (stream: 'stdout' | 'stderr', error: unknown) => void;
}): (level: LogLevel, args: unknown[]) => void {
  const failed = new Set<'stdout' | 'stderr'>();
  const fail = (stream: 'stdout' | 'stderr', error: unknown): void => {
    if (failed.has(stream)) return;
    failed.add(stream);
    try {
      options.onError(stream, error);
    } catch {
      // Reporting a broken output must not introduce another failure.
    }
  };
  options.stdout.on('error', (error) => fail('stdout', error));
  options.stderr.on('error', (error) => fail('stderr', error));

  return (level, args) => {
    const stream = level === 'info' ? 'stdout' : 'stderr';
    if (failed.has(stream)) return;
    try {
      if (level === 'error') options.console.error(...args);
      else if (level === 'warn') options.console.warn(...args);
      else options.console.log(...args);
    } catch (error) {
      fail(stream, error);
    }
  };
}
