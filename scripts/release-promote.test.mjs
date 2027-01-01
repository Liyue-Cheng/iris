// Exercise the real receipt ZIPs and promotion code without a GitHub token or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { fingerprint } from './release-files.mjs';

test('approve only the reviewed draft and read back all seven assets', { skip: process.platform === 'win32' }, async t => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'iris-promotion-'));
  const exec = child.execFileSync;
  const old = process.env;
  process.chdir(root);
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    process.env = old;
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  const repo = 'Liyue-Cheng/iris';
  const sha = 'a'.repeat(40);
  const tag = 'v1.2.3';
  const draft = { id: 15, draft: true, tag_name: tag, prerelease: false, assets: [] };
  const bytes = new Map();
  const assets = (name, data) => {
    const item = { name, state: 'uploaded', id: 20 + bytes.size };
    bytes.set(item.id, data);
    draft.assets.push(item);
    return item;
  };
  const windows = ['Iris-1.2.3-setup.exe', 'Iris-1.2.3-setup.exe.blockmap', 'Iris-1.2.3-portable.exe', 'latest.yml'];
  const mac = ['Iris-1.2.3-arm64.dmg'];
  for (const [target, names] of Object.entries({ windows, macos: mac })) {
    for (const name of names) writeFileSync(name, name);
    const file = `provenance-${target}.json`;
    writeFileSync(file, JSON.stringify({ version: '1.2.3', sha, target, tag, run: '1', attempt: '1',
      arch: target === 'windows' ? 'x64' : 'arm64', files: names.map(n => fingerprint('.', n)),
      checks: { appSignature: true, dmgSignature: true, team: true, notarized: true, stapled: true, gatekeeper: true, smoke: true } }));
    names.push(file);
  }
  for (const n of mac) assets(n, readFileSync(n));
  exec('zip', ['-q', '10.zip', ...windows]);
  process.env = { PATH: old.PATH, GH_TOKEN: 'fixture', GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: sha, TAG: tag, GITHUB_STEP_SUMMARY: join(root, 'summary'), GITHUB_RUN_ATTEMPT: '1',
    WINDOWS: '10', FILES: JSON.stringify(windows.sort().map(n => fingerprint('.', n))) };
  const routes = {
    [`git/ref/tags/${tag}`]: { object: { sha } }, [`commits/refs/tags/${tag}`]: { sha },
    [`compare/${sha}...main`]: { status: 'identical' }, 'releases/15': draft,
  };
  for (const [run, kind, artifact] of [[1, 'verified-release', 10], [1, 'prepare', 11], [2, 'review', 12]]) {
    routes[`actions/runs/${run}`] = { run_attempt: 1, head_sha: sha, path: '.github/workflows/release.yml',
      head_branch: 'main', event: 'workflow_dispatch', conclusion: 'success',
      repository: { full_name: repo }, head_repository: { full_name: repo } };
    routes[`actions/runs/${run}/artifacts?name=${kind}-1`] = { total_count: 1,
      artifacts: [{ name: `${kind}-1`, expired: false, id: artifact, workflow_run: { id: run } }] };
  }
  t.mock.method(child, 'execFileSync', (cmd, args, opts) => {
    if (cmd === 'unzip') return exec(cmd, args, opts);
    assert.equal(cmd, 'gh');
    const route = args[3].slice(`repos/${repo}/`.length);
    if (route.startsWith('actions/artifacts/')) {
      assert.deepEqual(args.slice(4), [], 'Actions ZIP endpoint rejects octet-stream');
      return writeFileSync(opts.stdio[1], readFileSync(route.split('/')[2] + '.zip'));
    }
    if (route.startsWith('releases/assets/')) {
      assert.deepEqual(args.slice(4), ['-H', 'Accept: application/octet-stream']);
      return writeFileSync(opts.stdio[1], bytes.get(Number(route.split('/')[2])));
    }
    if (args.includes('PATCH')) {
      assert.equal(draft.assets.length, 7);
      draft.draft = false;
    }
    assert(routes[route], route);
    return JSON.stringify(routes[route]);
  });
  syncBuiltinESMExports();
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const item = assets(new URL(url).searchParams.get('name'), Buffer.from(await body.arrayBuffer()));
    return { status: 201, json: async () => item };
  });
  async function stage(stage, run, record = '') {
    Object.assign(process.env, { STAGE: stage, GITHUB_RUN_ID: String(run), RECORD: record });
    await import(`./release-promote.mjs?run=${run}`);
    if (stage !== 'publish') exec('zip', ['-q', `${10 + run}.zip`, 'receipt.json']);
    if (stage !== 'publish') renameSync('receipt.json', `${stage}.json`);
  }
  await stage('prepare', 1);
  await stage('review', 2, '1:1:15:20:21:' + fingerprint('.', mac[1]).sha256);
  assert.equal(draft.draft, true);
  draft.assets[0].id = 77;
  await assert.rejects(stage('publish', 3, '2:1'), /77/);
  assert.equal(draft.assets.length, 2);
  draft.assets[0].id = 20;
  bytes.set(20, Buffer.from('changed'));
  await assert.rejects(stage('publish', 4, '2:1'), /checksum mismatch/);
  assert.equal(draft.draft, true);
  bytes.set(20, readFileSync(mac[0]));
  await stage('publish', 5, '2:1');
  assert.equal(draft.draft, false);
  assert.equal(bytes.size, 7);
});
