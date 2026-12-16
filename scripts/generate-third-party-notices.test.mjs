import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

test('CSS-only optional tools do not change notices, but shipped optional packages must have licenses', (t) => {
  // Keep the fixture under the project so the generator can load TypeScript.
  const cache = join(import.meta.dirname, '..', '.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(join(cache, 'notices-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, value) => writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'src'));
  copyFileSync(join(import.meta.dirname, 'generate-third-party-notices.mjs'), join(root, 'scripts/generate-third-party-notices.mjs'));
  write('src/index.ts', "import 'renderer';");
  write('package.json', { dependencies: { runtime: '1' }, devDependencies: { renderer: '1', 'tailwindcss-animate': '1' } });
  const packages = {
    'node_modules/runtime': { optionalDependencies: { native: '1' } },
    'node_modules/renderer': { dev: true, optionalDependencies: { inline: '1' } },
    'node_modules/tailwindcss-animate': { peerDependencies: { css: '1' } },
    'node_modules/css': { dev: true, optionalDependencies: { watcher: '1', native: '1', inline: '1' } },
    'node_modules/watcher': { dev: true, optional: true },
    'node_modules/native': { optional: true },
    'node_modules/inline': { dev: true, optional: true },
  };
  write('package-lock.json', { packages });
  function install(path, license = true) {
    mkdirSync(join(root, path), { recursive: true });
    write(`${path}/package.json`, { name: path.split('/').pop(), version: '1.0.0', license: 'MIT' });
    if (license) write(`${path}/LICENSE`, 'Fixture license');
  }
  for (const path of Object.keys(packages)) {
    if (path !== 'node_modules/watcher') install(path);
  }
  const run = (...args) => spawnSync(process.execPath, ['scripts/generate-third-party-notices.mjs', ...args], { cwd: root, encoding: 'utf8' });
  const generated = run();
  assert.equal(generated.status, 0, generated.stderr);
  const notices = readFileSync(join(root, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  for (const name of ['native', 'inline', 'css', 'tailwindcss-animate']) assert.ok(notices.includes(`${name}@1.0.0`));

  install('node_modules/watcher', false);
  const checked = run('--check');
  assert.equal(checked.status, 0, checked.stderr);
  rmSync(join(root, 'node_modules/native/LICENSE'));
  const missing = run('--check');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /native@1\.0\.0 \(MIT\)/);
});
