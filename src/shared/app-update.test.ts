import { describe, expect, it } from 'vitest';
import { classifyUpdateError, isDownloadFailure, isNewerStable } from './app-update';

describe('update error classification', () => {
  it.each([
    [503, 'Service Unavailable', 'network'],
    [407, 'Proxy Authentication Required', 'proxy'],
    [429, 'Too Many Requests', 'rateLimited'],
    [404, 'Not Found', 'sourceMissing'],
  ] as const)('classifies manifest HTTP %s by status, not its URL', (statusCode, reason, expected) => {
    expect(classifyUpdateError({ statusCode, message: `${statusCode} ${reason}\nmethod: GET url: https://github.com/Liyue-Cheng/iris/releases/download/v1.2.0/latest.yml` }, 'check')).toBe(expected);
  });

  it.each([
    [407, 'downloadProxy'], [429, 'downloadRateLimited'],
  ] as const)('preserves the download step for HTTP %s', (statusCode, expected) => {
    const kind = classifyUpdateError(new Error(`Cannot download https://example.com/setup.exe, status ${statusCode}`), 'download');
    expect(kind).toBe(expected);
    expect(isDownloadFailure(kind)).toBe(true);
  });
  it.each([
    ['missing manifest', new Error('Cannot find latest.yml in the latest release artifacts (https://github.com/x/y/releases/download/v1/latest.yml): HttpError: 404'), 'sourceMissing'],
    ['manifest parse', { code: 'ERR_UPDATER_LATEST_YAML_PARSE', message: 'bad yaml' }, 'sourceMissing'],
    ['github 404', new Error('GitHub release check: 404'), 'sourceMissing'],
    ['dns failure', new Error('getaddrinfo ENOTFOUND github.com'), 'offline'],
    ['connection refused', new Error('connect ECONNREFUSED 140.82.112.4:443'), 'offline'],
    ['proxy auth', new Error('Proxy Authentication Required'), 'proxy'],
    ['rate limit', new Error('429 Too Many Requests'), 'rateLimited'],
    ['reset', new Error('socket hang up ECONNRESET'), 'network'],
    ['server error', new Error('GitHub release check: 503'), 'network'],
    ['unknown', new Error('boom'), 'unknown'],
  ] as const)('maps %s to %s', (_label, failure, expected) => {
    expect(classifyUpdateError(failure, 'check')).toBe(expected);
  });

  it('never reports a publisher problem as the user network for checks', () => {
    const failure = new Error('Cannot find latest.yml in the latest release artifacts: HttpError: 404');
    expect(classifyUpdateError(failure, 'check')).toBe('sourceMissing');
  });

  it('classifies download failures by step', () => {
    expect(classifyUpdateError(new Error('ENOSPC: no space left on device'), 'download')).toBe('downloadDisk');
    expect(classifyUpdateError(new Error('sha512 checksum mismatch'), 'download')).toBe('integrity');
    expect(classifyUpdateError(new Error('net::ERR_CONNECTION_RESET'), 'download')).toBe('downloadNetwork');
    expect(classifyUpdateError(new Error('Cannot find latest.yml: 404'), 'download')).toBe('downloadNetwork');
    expect(classifyUpdateError(new Error('anything'), 'install')).toBe('install');
  });

  it('only treats download-step failures as resumable downloads', () => {
    expect(isDownloadFailure('downloadNetwork')).toBe(true);
    expect(isDownloadFailure('integrity')).toBe(true);
    expect(isDownloadFailure('sourceMissing')).toBe(false);
    expect(isDownloadFailure(undefined)).toBe(false);
  });
});

describe('stable channel', () => {
  it('compares stable versions only', () => {
    expect(isNewerStable('1.2.0', '1.1.0')).toBe(true);
    expect(isNewerStable('1.2.0-beta.1', '1.1.0')).toBe(false);
  });
});
