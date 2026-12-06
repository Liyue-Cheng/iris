/** Failure kinds the UI reports as distinct, actionable messages. */
export type UpdateErrorKind =
  | 'offline' | 'network' | 'proxy' | 'rateLimited' | 'sourceMissing'
  | 'downloadNetwork' | 'downloadDisk' | 'downloadProxy' | 'downloadRateLimited'
  | 'integrity' | 'install' | 'unknown';

export interface AppUpdateState {
  mode: 'disabled' | 'manual' | 'install';
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error';
  currentVersion: string;
  version?: string | undefined;
  notes?: string | undefined;
  percent?: number | undefined;
  transferred?: number | undefined;
  total?: number | undefined;
  bytesPerSecond?: number | undefined;
  error?: UpdateErrorKind | undefined;
  installCanceled?: boolean;
  /** Epoch milliseconds of the last completed check, successful or not. */
  lastCheckedAt?: number;
}

/** Only stable, numeric semver releases participate in the first channel. */
export function stableVersion(value: string): number[] | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[\w.-]+)?$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1, 4).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

export function isNewerStable(candidate: string, current: string): boolean {
  const next = stableVersion(candidate);
  const previous = stableVersion(current.split('-')[0]!);
  if (!next || !previous) return false;
  for (let i = 0; i < 3; i++) {
    if (next[i] !== previous[i]) return next[i]! > previous[i]!;
  }
  return current.includes('-');
}

/** True when the last failure came from downloading, so a retry can resume at
 * the download step instead of re-running the whole check. */
export function isDownloadFailure(kind: UpdateErrorKind | undefined): boolean {
  return kind === 'downloadNetwork' || kind === 'downloadDisk' || kind === 'integrity'
    || kind === 'downloadProxy' || kind === 'downloadRateLimited';
}

function errorText(failure: unknown): string {
  if (!failure || typeof failure !== 'object') return String(failure ?? '').toUpperCase();
  const record = failure as { code?: unknown; message?: unknown; statusCode?: unknown };
  return `${String(record.code ?? '')} ${String(record.statusCode ?? '')} ${String(record.message ?? '')}`.toUpperCase();
}

/**
 * Maps an updater or HTTP failure onto one user-facing cause.
 *
 * electron-updater reports a missing manifest as "Cannot find latest.yml in the
 * latest release artifacts … HttpError: 404" — a publisher problem, not the
 * user's network, so it must not be shown as "check your connection".
 */
export function classifyUpdateError(failure: unknown, phase: 'check' | 'download' | 'install'): UpdateErrorKind {
  if (phase === 'install') return 'install';
  const text = errorText(failure);
  const download = phase === 'download';
  const disk = /ENOSPC|NO SPACE LEFT/.test(text);
  const integrity = /ERR_UPDATER_SIGNATURE|ERR_UPDATER_INVALID|CHECKSUM|SHA512|SIGNATURE MISMATCH/.test(text);
  const sourceMissing = /CANNOT FIND .*\.YML|ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|NO PUBLISHED VERSIONS|ERR_UPDATER_LATEST_YAML_PARSE|ERR_UPDATER_NO_PUBLISHED_VERSIONS/.test(text)
    || (!download && /(^|\D)404(\D|$)/.test(text));
  if (disk) return download ? 'downloadDisk' : 'unknown';
  if (integrity) return download ? 'integrity' : 'sourceMissing';
  if (!download && sourceMissing) return 'sourceMissing';
  if (/(^|\D)429(\D|$)|RATE LIMIT|TOO MANY REQUESTS/.test(text)) return download ? 'downloadRateLimited' : 'rateLimited';
  if (/(^|\D)407(\D|$)|PROXY AUTHENTICATION REQUIRED/.test(text)) return download ? 'downloadProxy' : 'proxy';
  if (/ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|OFFLINE/.test(text)) {
    return download ? 'downloadNetwork' : 'offline';
  }
  if (/ETIMEDOUT|ECONNRESET|EPIPE|EAI_AGAIN|TIMEOUT|NETWORK|(^|\D)5\d\d(\D|$)/.test(text)) {
    return download ? 'downloadNetwork' : 'network';
  }
  if (download) return 'downloadNetwork';
  return 'unknown';
}
