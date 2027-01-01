// No npm dependencies. Only run this code from the reviewed main branch.
import { execFileSync } from 'node:child_process';
import { openAsBlob, openSync, closeSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export const repo = 'Liyue-Cheng/iris';
export const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16e6 }).trim();
export const api = (route, ...args) => JSON.parse(gh('api', '--hostname', 'github.com', `repos/${repo}/${route}`, ...args));
export const id = value => {
  assert.match(String(value), /^[1-9]\d*$/);
  assert(Number.isSafeInteger(Number(value)));
  return String(value);
};
export function source(tag) {
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  const ref = api(`git/ref/tags/${tag}`).object;
  const sha = api(`commits/refs/tags/${tag}`).sha;
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert(['ahead', 'identical'].includes(api(`compare/${sha}...main`).status), 'Tag is outside main');
  return { tag, version: tag.slice(1), sha, tagObject: ref.sha };
}
export function download(route, path) {
  const fd = openSync(path, 'wx');
  try {
    // Actions ZIPs redirect with the default API media type. Only Release
    // assets require an explicit binary response instead of their metadata.
    const headers = route.startsWith('releases/assets/') ? ['-H', 'Accept: application/octet-stream'] : [];
    execFileSync('gh', ['api', '--hostname', 'github.com', `repos/${repo}/${route}`, ...headers],
      { stdio: ['ignore', fd, 'inherit'] });
  } finally { closeSync(fd); }
}
export function artifact(batch, name) {
  const items = api(`actions/runs/${id(batch.run)}/artifacts?name=${name}-${id(batch.attempt)}`);
  assert.equal(items.total_count, 1, 'Missing or ambiguous artifact');
  const [item] = items.artifacts;
  assert.equal(item.name, `${name}-${batch.attempt}`);
  assert.equal(item.expired, false);
  assert.equal(String(item.workflow_run.id), batch.run);
  return id(item.id);
}
export function receipt(kind, batch, src) {
  const run = api(`actions/runs/${id(batch.run)}`);
  assert.equal(run.path, '.github/workflows/release.yml');
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.head_branch, 'main');
  assert.equal(run.head_repository.full_name, repo);
  assert.equal(run.repository.full_name, repo);
  assert.equal(run.head_sha, src.sha);
  assert.equal(run.conclusion, 'success');
  assert.equal(String(run.run_attempt), batch.attempt);
  const directory = mkdtempSync(join(tmpdir(), 'iris-record-'));
  try {
    const zip = join(directory, 'receipt.zip');
    download(`actions/artifacts/${artifact(batch, kind)}/zip`, zip);
    const record = JSON.parse(execFileSync('unzip', ['-p', zip, 'receipt.json'], { encoding: 'utf8' }));
    assert.deepEqual(record.source, src);
    assert.deepEqual(record[kind], batch);
    if (kind === 'prepare') assert.equal(artifact(batch, 'verified-release'), record.windows);
    return record;
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
export function checkDraft(draft, tag, assets) {
  assert.equal(draft.draft, true);
  assert.equal(draft.tag_name, tag);
  assert.equal(draft.prerelease, false);
  assert.equal(draft.assets.length, Object.keys(assets).length);
  for (const item of draft.assets) {
    assert.equal(item.state, 'uploaded');
    assert.equal(id(item.id), assets[item.name]);
  }
}
export async function upload(draft, file, path) {
  assert.match(file, /^[\w.-]+$/);
  const url = `https://uploads.github.com/repos/${repo}/releases/${id(draft)}/assets?name=${file}`;
  const token = process.env.GH_TOKEN || gh('auth', 'token', '--hostname', 'github.com');
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', body: await openAsBlob(path),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'User-Agent': 'iris-release' },
  });
  assert.equal(response.status, 201, `Asset upload failed: ${response.status}`);
  const item = await response.json();
  assert.equal(item.state, 'uploaded');
  assert.equal(item.name, file);
  return id(item.id);
}
