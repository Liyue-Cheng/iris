/**
 * @file src/main/command-trust.ts
 * @purpose Machine-local authorization for project toolbar commands.
 *
 * A remembered authorization is keyed by the canonical project root and a
 * digest of the exact command string, its terminal type and its repeat
 * policy: what was approved, not which button asked. Icons, descriptions,
 * order, ids and the settings file revision are not part of it, so editing
 * them never asks again. Only the main process writes this store; project
 * files, prompts and the generic settings channel cannot.
 *
 * The file holds digests only. Commands may carry secrets and are never
 * copied here or into diagnostics.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { CommandTrustProject, ProjectSettingsSnapshot, ProjectToolbarAction } from '@shared/types';
import { writeFileAtomic } from './atomic-write';
import { logger } from './logger';

/** Bump when the digest inputs change; older records then stop matching. */
export const COMMAND_TRUST_RULE = 1;
const STORE_VERSION = 1;

/** Effective repeat policy: an omitted policy and an explicit `new` launch identically. */
export function effectiveRepeat(action: Pick<ProjectToolbarAction, 'terminal' | 'onRepeat'>): 'new' | 'restart' {
  return action.terminal === 'iris' && action.onRepeat === 'restart' ? 'restart' : 'new';
}

/**
 * SHA-256 over a fixed-order JSON array: the command string byte for byte
 * (no trimming or case folding), the terminal type and the repeat policy.
 * The project root is the store key, so the working directory is implied.
 */
export function commandDigest(action: Pick<ProjectToolbarAction, 'command' | 'terminal' | 'onRepeat'>): string {
  return createHash('sha256').update(JSON.stringify([
    COMMAND_TRUST_RULE, action.command, action.terminal, effectiveRepeat(action),
  ]), 'utf8').digest('hex');
}

interface StoreFile {
  version: number;
  /** root → digest → confirmation time. */
  projects: Record<string, Record<string, { rule: number; confirmedAt: string }>>;
  /** Roots that held a whole-project trust before per-command authorization. */
  legacyRoots: string[];
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{64}$/.test(value);
}

function parse(text: string): StoreFile | 'newer' | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const file = raw as Partial<StoreFile>;
  if (typeof file.version !== 'number') return null;
  if (file.version > STORE_VERSION) return 'newer';
  if (file.version !== STORE_VERSION || !file.projects || typeof file.projects !== 'object' ||
      Array.isArray(file.projects) || !Array.isArray(file.legacyRoots)) return null;
  const projects: StoreFile['projects'] = {};
  for (const [root, entries] of Object.entries(file.projects)) {
    if (!isAbsolute(root) || !entries || typeof entries !== 'object' || Array.isArray(entries)) return null;
    const kept: StoreFile['projects'][string] = {};
    for (const [digest, record] of Object.entries(entries)) {
      if (!isDigest(digest) || !record || typeof record.rule !== 'number' ||
          typeof record.confirmedAt !== 'string') return null;
      if (record.rule === COMMAND_TRUST_RULE) kept[digest] = { rule: record.rule, confirmedAt: record.confirmedAt };
    }
    if (Object.keys(kept).length > 0) projects[root] = kept;
  }
  if (file.legacyRoots.some(root => typeof root !== 'string')) return null;
  return { version: STORE_VERSION, projects, legacyRoots: [...new Set(file.legacyRoots)] };
}

export class CommandTrustStore {
  private data: StoreFile = { version: STORE_VERSION, projects: {}, legacyRoots: [] };
  /** An unreadable or newer store must never be replaced with empty defaults. */
  private writable = true;
  private tail: Promise<void> = Promise.resolve();
  private readonly pending = new Set<{ root: string; digest: string }>();
  private readonly revocations = new Map<string, number>();
  private readonly listeners = new Set<(root: string) => void>();

  /** `path` null keeps authorizations in memory only (tests). */
  constructor(private readonly path: string | null) {}

  /**
   * Load the store. `legacyRoots` are the projects that held the old
   * whole-project trust; they are not converted into per-command records and
   * only earn a one-time explanation on their next confirmation.
   */
  async load(legacyRoots: readonly string[] = []): Promise<void> {
    if (this.path) {
      let text: string | null = null;
      try {
        text = await fs.readFile(this.path, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.writable = false;
          logger.warn('CommandTrust', 'authorization store is unreadable; asking every time', err);
          return;
        }
      }
      if (text !== null) {
        const parsed = parse(text);
        if (parsed === 'newer') {
          this.writable = false;
          logger.warn('CommandTrust', 'authorization store was written by a newer Iris; asking every time');
        } else if (parsed) {
          this.data = parsed;
        } else {
          logger.warn('CommandTrust', 'authorization store is damaged; starting empty');
        }
      }
    }
    const added = legacyRoots.filter(root => !this.data.legacyRoots.includes(root) && !this.data.projects[root]);
    if (added.length > 0 && this.writable) {
      this.data.legacyRoots.push(...added);
      await this.persist().catch(err => logger.warn('CommandTrust', 'could not record migrated projects', err));
    }
  }

  /** Whether "remember" can be offered at all. */
  get available(): boolean {
    return this.writable;
  }

  has(root: string, digest: string): boolean {
    return this.writable && this.data.projects[root]?.[digest] !== undefined;
  }

  /** Changes on every revocation for this project; a request that started earlier must not save. */
  revision(root: string): number {
    return this.revocations.get(root) ?? 0;
  }

  /** Whether this project still owes the "trust is now per command" explanation. */
  isLegacy(root: string): boolean {
    return this.data.legacyRoots.includes(root);
  }

  /** The explanation was shown and acted on; do not repeat it. */
  async acknowledgeLegacy(root: string): Promise<void> {
    if (!this.isLegacy(root)) return;
    this.data.legacyRoots = this.data.legacyRoots.filter(entry => entry !== root);
    await this.persist().catch(err => logger.warn('CommandTrust', 'could not clear the migration note', err));
  }

  /**
   * Remember one command after it actually started. Returns false, without
   * writing, when the store is unavailable or an authorization for this
   * project was revoked since the request began.
   * @throws when the record could not be written; nothing is remembered then.
   */
  async remember(root: string, digest: string, revisionAtRequest: number): Promise<boolean> {
    if (!this.writable || this.revision(root) !== revisionAtRequest) return false;
    if (this.has(root, digest)) return true;
    const grant = { root, digest };
    this.pending.add(grant);
    const current = (): boolean => this.pending.has(grant) && this.revision(root) === revisionAtRequest;
    return this.enqueue(async () => {
      try {
        if (!current()) return false;
        if (this.has(root, digest)) return true;
        // Stage the new record privately. No one can reuse a pending grant,
        // and a failed write has no in-memory changes to roll back.
        const record = { rule: COMMAND_TRUST_RULE, confirmedAt: new Date().toISOString() };
        const projects = {
          ...this.data.projects,
          [root]: { ...this.data.projects[root], [digest]: record },
        };
        await this.write({ ...this.data, projects }, current);
        // Revocations and pruning take effect synchronously while I/O is in
        // flight. Publish only our own digest into the latest state.
        if (!current()) return false;
        (this.data.projects[root] ??= {})[digest] = record;
        this.notify(root);
        return true;
      } finally {
        this.pending.delete(grant);
      }
    });
  }

  /**
   * Revoke one command, or every command of a project when `digest` is omitted.
   * Memory changes first so pending requests are refused even if the write fails.
   * @throws when the file could not be updated: the revocation holds for this
   *   run of Iris but may come back after a restart.
   */
  async revoke(root: string, digest?: string): Promise<void> {
    this.revocations.set(root, this.revision(root) + 1);
    const entries = this.data.projects[root];
    if (entries) {
      if (digest === undefined) delete this.data.projects[root];
      else {
        delete entries[digest];
        if (Object.keys(entries).length === 0) delete this.data.projects[root];
      }
    }
    if (digest === undefined) this.data.legacyRoots = this.data.legacyRoots.filter(entry => entry !== root);
    this.notify(root);
    if (this.writable) await this.persist();
  }

  /** Apply the same completeness checks to settings, watcher and launch reads. */
  observe(root: string, snapshot: Pick<ProjectSettingsSnapshot, 'settings' | 'exists' | 'error' | 'diagnostics'>): string[] {
    const digests = snapshot.settings.toolbar.actions.map(commandDigest);
    if (snapshot.exists && !snapshot.error && snapshot.diagnostics.length === 0) {
      this.retain(root, new Set(digests));
    }
    return digests;
  }

  /** Retire only the commands missing from a complete, valid configuration. */
  retain(root: string, digests: ReadonlySet<string>): void {
    if (!this.writable) return;
    let cancelled = false;
    for (const grant of this.pending) {
      if (grant.root === root && !digests.has(grant.digest)) {
        this.pending.delete(grant);
        cancelled = true;
      }
    }
    const entries = this.data.projects[root];
    const stale = entries ? Object.keys(entries).filter(digest => !digests.has(digest)) : [];
    if (!cancelled && !stale.length) return;
    if (entries && stale.length) {
      for (const digest of stale) delete entries[digest];
      if (Object.keys(entries).length === 0) delete this.data.projects[root];
      this.notify(root);
    }
    // A rename can already be in flight when its grant is cancelled.
    void this.persist().catch(err => logger.warn('CommandTrust', 'could not prune stale authorizations', err));
  }

  /** Projects with remembered commands on this machine, including ones no longer open. */
  projects(): CommandTrustProject[] {
    if (!this.writable) return [];
    return Object.entries(this.data.projects)
      .map(([root, entries]) => ({ root, count: Object.keys(entries).length }))
      .sort((a, b) => a.root.localeCompare(b.root));
  }

  onChange(listener: (root: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(root: string): void {
    for (const listener of this.listeners) listener(root);
  }

  /** Drain outstanding writes (including asynchronous pruning) before exit. */
  async flush(): Promise<void> {
    await this.tail;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  private persist(): Promise<void> {
    return this.enqueue(() => this.write(this.data));
  }

  private async write(data: StoreFile, current?: () => boolean): Promise<void> {
    if (!this.path || !this.writable) return;
    const cancelled = new Error('Authorization withdrawn during save');
    try {
      await writeFileAtomic(this.path, `${JSON.stringify(data, null, 2)}\n`, {
        validateBeforeReplace: async () => {
          if (current && !current()) throw cancelled;
        },
      });
    } catch (err) {
      if (err !== cancelled) throw err;
    }
  }
}
