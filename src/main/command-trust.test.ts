import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ProjectToolbarAction } from '@shared/types';
import { CommandTrustStore, commandDigest } from './command-trust';
import { logger } from './logger';

const base: ProjectToolbarAction = { id: 'dev', icon: 'play', description: 'Start', command: 'npm run dev', terminal: 'iris' };
const digest = commandDigest(base);
const root = resolve('fixtures', 'project-a');
const other = resolve('fixtures', 'project-b');

describe('commandDigest', () => {
  it.each<[string, Partial<ProjectToolbarAction>, boolean]>([
    ['icon', { icon: 'rocket' }, true],
    ['description', { description: 'Renamed' }, true],
    ['id', { id: 'copy-of-dev' }, true],
    ['explicit new instead of an omitted policy', { onRepeat: 'new' }, true],
    ['argument', { command: 'npm run dev -- --host' }, false],
    ['quoting', { command: 'npm run "dev"' }, false],
    ['pipe', { command: 'npm run dev | tee log' }, false],
    ['trailing whitespace', { command: 'npm run dev ' }, false],
    ['letter case', { command: 'npm run Dev' }, false],
    ['terminal', { terminal: 'system' }, false],
    ['switch to restart', { onRepeat: 'restart' }, false],
  ])('changing %s keeps the authorization: %o → %s', (_name, patch, same) => {
    expect(commandDigest({ ...base, ...patch }) === digest).toBe(same);
  });

  it('does not depend on the action having an id', () => {
    const { id: _id, ...legacy } = base;
    expect(commandDigest(legacy)).toBe(digest);
  });

  it('asks again in both directions between new and restart', () => {
    const restart = commandDigest({ ...base, onRepeat: 'restart' });
    expect(restart).not.toBe(commandDigest({ ...base, onRepeat: 'new' }));
    // A system terminal has no restart; a stray policy there launches the same way.
    expect(commandDigest({ ...base, terminal: 'system', onRepeat: 'restart' }))
      .toBe(commandDigest({ ...base, terminal: 'system' }));
  });
});

describe('CommandTrustStore', () => {
  let dir: string;
  let path: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'iris-command-trust-'));
    path = join(dir, 'command-trust.json');
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const open = async (legacy: string[] = []): Promise<CommandTrustStore> => {
    const store = new CommandTrustStore(path);
    await store.load(legacy);
    return store;
  };

  it('remembers per project and command, survives a restart, and never stores the command text', async () => {
    const store = await open();
    expect(await store.remember(root, digest, store.revision(root))).toBe(true);
    expect(store.has(root, digest)).toBe(true);
    expect(store.has(other, digest)).toBe(false);
    expect(store.has(root, commandDigest({ ...base, command: 'npm run build' }))).toBe(false);

    const text = await fs.readFile(path, 'utf8');
    expect(text).not.toContain('npm run dev');
    const reopened = await open();
    expect(reopened.has(root, digest)).toBe(true);
    expect(reopened.projects()).toEqual([{ root, count: 1 }]);
  });

  it('revokes one command or a whole project, durably', async () => {
    const build = commandDigest({ ...base, command: 'npm run build' });
    const store = await open();
    await store.remember(root, digest, 0);
    await store.remember(root, build, 0);
    await store.remember(other, digest, 0);

    await store.revoke(root, digest);
    expect([store.has(root, digest), store.has(root, build), store.has(other, digest)]).toEqual([false, true, true]);
    await store.revoke(root);
    expect((await open()).projects()).toEqual([{ root: other, count: 1 }]);
  });

  it('refuses to save for a request that began before a revocation', async () => {
    const store = await open();
    const atRequest = store.revision(root);
    await store.revoke(root);
    expect(await store.remember(root, digest, atRequest)).toBe(false);
    expect(store.has(root, digest)).toBe(false);
    // A revocation in another project does not disturb this one.
    await store.revoke(other);
    expect(await store.remember(root, digest, store.revision(root))).toBe(true);
  });

  // Pause exactly one real atomic replacement. Other writes still hit the
  // temporary file, so reopening tests the actual on-disk result too.
  function pauseReplacement() {
    let started!: () => void;
    let finish!: () => void;
    let fail!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const resume = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = () => reject(new Error('I/O failure'));
    });
    const rename = fs.rename;
    vi.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
      started();
      await resume;
      await rename(from, to);
    });
    return { entered, finish, fail };
  }

  it('never restores a revoked command when another save fails mid-write', async () => {
    const store = await open();
    await store.remember(root, digest, 0);
    const build = commandDigest({ ...base, command: 'npm run build' });
    const io = pauseReplacement();
    const saving = store.remember(root, build, 0);
    await io.entered;
    const revoking = store.revoke(root, digest);
    const immediatelyRevoked = !store.has(root, digest);
    io.fail();
    await expect(saving).rejects.toThrow('I/O failure');
    await revoking;
    expect(immediatelyRevoked).toBe(true);
    expect(store.projects()).toEqual([]);
    expect((await open()).projects()).toEqual([]);
  });

  it('never exposes a pending grant or loses a later successful save on rollback', async () => {
    const store = await open();
    const build = commandDigest({ ...base, command: 'npm run build' });
    const io = pauseReplacement();
    const first = store.remember(root, digest, 0);
    await io.entered;
    const visible = store.has(root, digest);
    const second = store.remember(root, build, 0);
    io.fail();
    await expect(first).rejects.toThrow('I/O failure');
    expect(await second).toBe(true);
    expect(visible).toBe(false);
    for (const instance of [store, await open()]) {
      expect(instance.has(root, digest)).toBe(false);
      expect(instance.has(root, build)).toBe(true);
    }
  });

  it.each(['revoke', 'prune'])('does not publish a late grant after %s during replacement', async reason => {
    const store = await open();
    const io = pauseReplacement();
    const saving = store.remember(root, digest, 0);
    await io.entered;
    const removal = reason === 'revoke' ? store.revoke(root) : store.retain(root, new Set());
    io.finish();
    expect(await saving).toBe(false);
    await removal;
    await store.flush();
    expect(store.projects()).toEqual([]);
    expect((await open()).projects()).toEqual([]);
  });

  it('keeps a concurrent grant when only an unrelated digest is pruned', async () => {
    const store = await open();
    await store.remember(root, digest, 0);
    const build = commandDigest({ ...base, command: 'npm run build' });
    const io = pauseReplacement();
    const saving = store.remember(root, build, 0);
    await io.entered;
    store.retain(root, new Set([build]));
    io.finish();
    expect(await saving).toBe(true);
    await store.flush();
    for (const instance of [store, await open()]) {
      expect(instance.has(root, digest)).toBe(false);
      expect(instance.has(root, build)).toBe(true);
    }
  });

  it('retires authorizations whose command left the configuration, so restoring it asks again', async () => {
    const store = await open();
    await store.remember(root, digest, 0);
    store.retain(root, new Set([commandDigest({ ...base, command: 'npm run dev -- --host' })]));
    expect(store.has(root, digest)).toBe(false);
    store.retain(root, new Set([digest]));
    expect(store.has(root, digest)).toBe(false);
    await store.flush();
    expect((await open()).has(root, digest)).toBe(false);
  });

  it('keeps revoking in memory and reports the failure when the file cannot be written', async () => {
    const store = await open();
    await store.remember(root, digest, 0);
    await fs.rm(path);
    await fs.mkdir(path);
    await expect(store.revoke(root, digest)).rejects.toThrow();
    expect(store.has(root, digest)).toBe(false);
  });

  it('remembers nothing when the record cannot be written', async () => {
    const store = await open();
    await fs.mkdir(path);
    await expect(store.remember(root, digest, 0)).rejects.toThrow();
    expect(store.has(root, digest)).toBe(false);
  });

  it('keeps an unreadable store intact through migration, remember and revoke', async () => {
    const original = JSON.stringify({ version: 2, projects: {}, legacyRoots: [] });
    await fs.writeFile(path, original);
    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    const store = await open([other]);
    expect(store.available).toBe(false);
    expect(await store.remember(root, digest, 0)).toBe(false);
    await store.revoke(root);
    expect(await fs.readFile(path, 'utf8')).toBe(original);
    expect((await open()).available).toBe(false);
  });

  it('asks every time and leaves the file alone when it was written by a newer Iris', async () => {
    const newer = JSON.stringify({ version: 2, projects: { [root]: { [digest]: { rule: 1, confirmedAt: 'x' } } }, legacyRoots: [] });
    await fs.writeFile(path, newer);
    const store = await open([other]);
    expect(store.available).toBe(false);
    expect(store.has(root, digest)).toBe(false);
    expect(await store.remember(root, digest, 0)).toBe(false);
    await store.revoke(root);
    expect(await fs.readFile(path, 'utf8')).toBe(newer);
  });

  it.each([
    ['not JSON', '{'],
    ['wrong shape', JSON.stringify({ version: 1, projects: [], legacyRoots: [] })],
    ['a relative root', JSON.stringify({ version: 1, projects: { 'relative': {} }, legacyRoots: [] })],
    ['a malformed digest', JSON.stringify({ version: 1, projects: { [root]: { nope: { rule: 1, confirmedAt: 'x' } } }, legacyRoots: [] })],
  ])('starts empty instead of trusting a damaged file: %s', async (_name, text) => {
    await fs.writeFile(path, text);
    const store = await open();
    expect(store.available).toBe(true);
    expect(store.projects()).toEqual([]);
    expect(await store.remember(root, digest, 0)).toBe(true);
    expect((await open()).has(root, digest)).toBe(true);
  });

  it('ignores records made under a different digest rule', async () => {
    await fs.writeFile(path, JSON.stringify({ version: 1,
      projects: { [root]: { [digest]: { rule: 0, confirmedAt: 'x' } } }, legacyRoots: [] }));
    expect((await open()).has(root, digest)).toBe(false);
  });

  it('carries old whole-project trust over only as a one-time notice', async () => {
    const store = await open([root]);
    expect(store.isLegacy(root)).toBe(true);
    expect(store.has(root, digest)).toBe(false);
    expect(store.projects()).toEqual([]);
    await store.acknowledgeLegacy(root);
    expect((await open([])).isLegacy(root)).toBe(false);
  });

  it('notifies listeners with the affected project', async () => {
    const store = await open();
    const seen: string[] = [];
    store.onChange(changed => seen.push(changed));
    await store.remember(root, digest, 0);
    await store.revoke(root, digest);
    expect(seen).toEqual([root, root]);
  });
});
