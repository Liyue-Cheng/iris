import { createHash } from 'node:crypto';
import type { ProtocolRelease } from '@shared/types';

export interface ProtocolBuild {
  version: number;
  body: string;
}

export function normalizePromptBody(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

export function protocolSha(body: string): string {
  return createHash('sha256').update(normalizePromptBody(body), 'utf8').digest('hex').slice(0, 12);
}

export function stampedVersion(value: string | undefined): number | null {
  return value !== undefined && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;
}

/** Storage-specific readers handle framing, missing files and legacy content.
 * An unattended upgrade additionally requires a known historical release. */
export function classifyVersionedBody(
  disk: ProtocolBuild & { sha: string | undefined },
  build: ProtocolBuild,
  history?: readonly ProtocolRelease[],
): 'ok' | 'newer' | 'modified' | 'outdated' | 'mismatch' {
  if (disk.version > build.version) return 'newer';
  const sha = protocolSha(disk.body);
  if (disk.sha !== sha) return 'modified';
  if (disk.version < build.version) {
    if (history && !history.some(entry => entry.version === disk.version && entry.sha === sha)) {
      return 'mismatch';
    }
    return 'outdated';
  }
  return normalizePromptBody(disk.body) === normalizePromptBody(build.body) ? 'ok' : 'mismatch';
}
