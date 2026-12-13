/**
 * Standalone protocol guides that Iris maintains as whole files under `.iris/`
 * (the settings guide and the document-operations guide). Each guide has its
 * own template, version and release history; the software protocol only
 * mentions them in prose, and agents read them on demand. Nothing here decides
 * which guide an agent reads.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { DOCUMENT_OPERATIONS_PROTOCOL_PATH, IRIS_DIR, SETTINGS_PROTOCOL_PATH } from '@shared/layout';
import type { GuideProtocolId, GuideProtocolState, ProtocolRelease } from '@shared/types';
import { writeFileAtomic } from './atomic-write';
import {
  DOCUMENT_OPERATIONS_PROTOCOL_CHANGELOG,
  DOCUMENT_OPERATIONS_PROTOCOL_TEMPLATE,
  DOCUMENT_OPERATIONS_PROTOCOL_VERSION,
  SETTINGS_PROTOCOL_CHANGELOG,
  SETTINGS_PROTOCOL_TEMPLATE,
  SETTINGS_PROTOCOL_VERSION,
} from './iris-templates';
import { classifyVersionedBody, normalizePromptBody, protocolSha, stampedVersion, type ProtocolBuild } from './protocol-version';

export interface GuideProtocolSpec extends ProtocolBuild {
  id: GuideProtocolId;
  /** Project-relative path of the file. */
  path: string;
  /** Header comment name, e.g. `iris-settings-protocol`. */
  marker: string;
  changelog: readonly ProtocolRelease[];
}

export const SETTINGS_GUIDE: GuideProtocolSpec = {
  id: 'settings',
  path: SETTINGS_PROTOCOL_PATH,
  marker: 'iris-settings-protocol',
  version: SETTINGS_PROTOCOL_VERSION,
  body: SETTINGS_PROTOCOL_TEMPLATE,
  changelog: SETTINGS_PROTOCOL_CHANGELOG,
};

export const DOCUMENT_OPERATIONS_GUIDE: GuideProtocolSpec = {
  id: 'document-operations',
  path: DOCUMENT_OPERATIONS_PROTOCOL_PATH,
  marker: 'iris-document-operations-protocol',
  version: DOCUMENT_OPERATIONS_PROTOCOL_VERSION,
  body: DOCUMENT_OPERATIONS_PROTOCOL_TEMPLATE,
  changelog: DOCUMENT_OPERATIONS_PROTOCOL_CHANGELOG,
};

/** Display and maintenance order. */
export const GUIDE_PROTOCOLS: readonly GuideProtocolSpec[] = [SETTINGS_GUIDE, DOCUMENT_OPERATIONS_GUIDE];

export function guideProtocolById(id: unknown): GuideProtocolSpec | undefined {
  return GUIDE_PROTOCOLS.find(spec => spec.id === id);
}

export function renderGuideProtocol(spec: GuideProtocolSpec): string {
  return `<!-- ${spec.marker} version="${spec.version}" sha="${protocolSha(spec.body)}" -->\n\n${normalizePromptBody(spec.body)}\n`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function inspect(text: string, spec: GuideProtocolSpec): Pick<GuideProtocolState, 'state' | 'diskVersion'> {
  const name = escapeRegExp(spec.marker);
  const markers = text.match(new RegExp(`<!--\\s*${name}\\b[^\\r\\n]*`, 'g')) ?? [];
  // A future writer may change the rest of the header. Never offer a downgrade.
  for (const marker of markers) {
    const version = stampedVersion(/\bversion="(\d+)"/.exec(marker)?.[1]);
    if (version && version > spec.version) return { state: 'newer', diskVersion: version };
  }
  if (markers.length > 1) return { state: 'duplicate', diskVersion: null };
  const header = new RegExp(`^<!-- ${name} version="(\\d+)" sha="([a-f0-9]{12})" -->\\r?\\n`).exec(text);
  const diskVersion = stampedVersion(header?.[1]);
  if (!header || !diskVersion) return { state: 'malformed', diskVersion: null };
  const state = classifyVersionedBody(
    { version: diskVersion, sha: header[2], body: text.slice(header[0].length) },
    spec,
    spec.changelog,
  );
  return { state, diskVersion };
}

export async function readGuideProtocol(root: string, spec: GuideProtocolSpec): Promise<GuideProtocolState> {
  const base = {
    id: spec.id, path: spec.path, version: spec.version, standardText: renderGuideProtocol(spec),
    changelog: spec.changelog, diskVersion: null, diskText: null, revision: null, error: null,
  };
  const target = join(root, spec.path);
  try {
    const parent = await fs.lstat(join(root, IRIS_DIR));
    if (!parent.isDirectory()) throw new Error(`Expected a project directory at ${IRIS_DIR}`);
    const stat = await fs.lstat(target).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (!stat) return { ...base, state: 'missing', revision: 'missing' };
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Expected a regular Markdown file up to 1 MiB');
    const data = await fs.readFile(target);
    const diskText = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (diskText.includes('\0')) throw new Error('Expected UTF-8 Markdown');
    return {
      ...base, ...inspect(diskText, spec), diskText,
      revision: createHash('sha256').update(data).digest('hex'),
    };
  } catch (err) {
    return { ...base, state: 'write-failed', error: String(err) };
  }
}

/** Only called after reviewing the exact revision, or for a missing/known-pristine release. */
export async function restoreGuideProtocol(
  root: string,
  spec: GuideProtocolSpec,
  expectedRevision: string,
): Promise<GuideProtocolState> {
  const target = join(root, spec.path);
  const validate = async (): Promise<void> => {
    const disk = await readGuideProtocol(root, spec);
    if (disk.error) throw new Error(disk.error);
    if (!disk.revision || disk.revision !== expectedRevision) throw new Error(`${spec.path} changed. Review the new file before retrying.`);
    if (disk.state === 'newer') throw new Error(`Update Iris to read ${spec.path}.`);
    if (disk.state !== 'missing' && ((await fs.lstat(target)).mode & 0o222) === 0) {
      throw new Error(`${spec.path} is read-only`);
    }
  };
  await validate();
  await writeFileAtomic(target, renderGuideProtocol(spec), {
    createOnly: expectedRevision === 'missing',
    validateBeforeReplace: validate,
  });
  const result = await readGuideProtocol(root, spec);
  if (result.state !== 'ok') throw new Error(result.error ?? `${spec.path} changed during save.`);
  return result;
}

export async function ensureGuideProtocol(root: string, spec: GuideProtocolSpec): Promise<GuideProtocolState> {
  const disk = await readGuideProtocol(root, spec);
  if (!disk.revision || (disk.state !== 'missing' && disk.state !== 'outdated')) return disk;
  try {
    return await restoreGuideProtocol(root, spec, disk.revision);
  } catch (err) {
    const latest = await readGuideProtocol(root, spec);
    if (latest.revision !== disk.revision) return latest;
    return { ...latest, state: 'write-failed', error: String(err) };
  }
}
