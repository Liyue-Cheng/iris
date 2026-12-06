export interface AppUpdateState {
  mode: 'disabled' | 'manual' | 'install';
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error';
  currentVersion: string;
  version?: string | undefined;
  notes?: string | undefined;
  percent?: number;
  error?: 'check' | 'download' | 'install' | undefined;
  installCanceled?: boolean;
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
