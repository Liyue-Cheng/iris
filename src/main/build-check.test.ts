import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTimeOf } from '@shared/build-info';
import { checkRendererBuild, findStaleMainSources } from './build-check';

vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'iris-build-check-'));
  await fs.mkdir(join(root, 'src/main'), { recursive: true });
  await fs.mkdir(join(root, 'src/shared'), { recursive: true });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('build check', () => {
  it('parses the build time of an id', () => {
    expect(buildTimeOf('2026-12-02T08:00:00.000Z/abc123')).toBe(Date.parse('2026-12-02T08:00:00.000Z'));
    expect(buildTimeOf('unbuilt')).toBeNull();
  });

  it('lists main-side sources newer than the build, ignoring tests', async () => {
    const built = new Date('2026-12-02T08:00:00.000Z');
    const old = new Date('2026-12-01T00:00:00.000Z');
    await fs.writeFile(join(root, 'src/main/old.ts'), '');
    await fs.utimes(join(root, 'src/main/old.ts'), old, old);
    await fs.writeFile(join(root, 'src/shared/new.ts'), '');
    await fs.writeFile(join(root, 'src/main/new.test.ts'), '');
    expect(await findStaleMainSources(root, `${built.toISOString()}/abc`)).toEqual(['src/shared/new.ts']);
    expect(await findStaleMainSources(root, 'unbuilt')).toEqual([]);
  });

  it('reports a renderer built from another config evaluation', async () => {
    const result = await checkRendererBuild('other-build', { dev: false, appRoot: root });
    expect(result.mismatch).toBe(true);
    expect(result.staleSources).toEqual([]);
  });
});
