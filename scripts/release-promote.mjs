import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { repo, source, receipt, api, id, checkDraft, download, upload } from './release-github.mjs';
import { fingerprint, verifyFiles } from './release-files.mjs';

const env = process.env;
const src = source(env.TAG);
assert.equal(env.GITHUB_REPOSITORY, repo);
assert.equal(env.GITHUB_REF, 'refs/heads/main');
assert.equal(env.GITHUB_SHA, src.sha);
const current = { run: id(env.GITHUB_RUN_ID), attempt: id(env.GITHUB_RUN_ATTEMPT) };
const summary = line => appendFileSync(env.GITHUB_STEP_SUMMARY, line + '\n\n');
const link = b => `https://github.com/${repo}/actions/runs/${b.run}/attempts/${b.attempt}`;
const save = data => writeFileSync('receipt.json', JSON.stringify(data), { flag: 'wx' });
const batch = (run, attempt) => ({ run: id(run), attempt: id(attempt) });
summary(`${src.tag} · ${src.sha} · ${link(current)}`);

if (env.STAGE === 'prepare') {
  save({ source: src, prepare: current, windows: id(env.WINDOWS), files: JSON.parse(env.FILES) });
  summary(`Windows artifact ${env.WINDOWS} · run ${current.run} · attempt ${current.attempt}`);
  summary(`    npm run release:mac -- ${src.tag} --run ${current.run} --attempt ${current.attempt}`);
} else {
  const publish = env.STAGE === 'publish';
  const args = env.RECORD.split(':');
  assert.equal(args.length, publish ? 2 : 6);
  const prior = publish ? receipt('review', batch(...args), src) : null;
  const prepare = prior?.prepare ?? batch(...args);
  const prepared = receipt('prepare', prepare, src);
  const draft = id(prior?.draft ?? args[2]);
  const mac = `Iris-${src.version}-arm64.dmg`;
  const manifest = 'provenance-macos.json';
  const assets = prior ? { ...prior.assets } : { [mac]: id(args[3]), [manifest]: id(args[4]) };
  const digest = prior?.digest ?? args[5];
  assert.match(digest, /^[a-f0-9]{64}$/);
  const root = mkdtempSync(join(tmpdir(), 'iris-review-'));
  const dir = join(root, 'files');
  mkdirSync(dir);
  const draftPath = `releases/${draft}`;
  function readDraft() {
    const release = api(draftPath);
    assert.equal(id(release.id), draft);
    checkDraft(release, src.tag, assets);
    return release;
  }
  function fetchAsset(name, folder) {
    download(`releases/assets/${id(assets[name])}`, join(folder, name));
    return fingerprint(folder, name);
  }
  readDraft();
  assert.equal(fetchAsset(manifest, dir).sha256, digest);
  fetchAsset(mac, dir);
  const zip = join(root, 'windows.zip');
  download(`actions/artifacts/${id(prepared.windows)}/zip`, zip);
  const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(names, prepared.files.map(f => f.name));
  execFileSync('unzip', ['-n', zip, '-d', dir]);
  // Same Windows bytes (including latest.yml) already checked by the read-only collector.
  assert.deepEqual(names.map(n => fingerprint(dir, n)), prepared.files);
  const files = verifyFiles(dir, { ...src, ...prepare }, true);
  const record = { source: src, prepare, windows: prepared.windows, draft, assets, digest, files };
  summary(`Prepared ${link(prepare)} · Windows ${prepared.windows} · draft ${draft}`);
  summary('    ' + JSON.stringify(assets));
  for (const f of files) summary(`    ${f.name}  ${f.size}  ${f.sha256}`);
  readDraft();
  if (!publish) {
    assert.equal(env.STAGE, 'review');
    save({ ...record, review: current });
    summary(`After acceptance: windows-macos, publish=true, record=${current.run}:${current.attempt}`);
  } else {
    assert.deepEqual(prior, { ...record, review: batch(...args) });
    summary(`Reviewed ${link(prior.review)}`);
    for (const name of names) assets[name] = await upload(draft, name, join(dir, name));
    const back = join(root, 'readback');
    mkdirSync(back);
    readDraft();
    assert.deepEqual(files.map(f => fetchAsset(f.name, back)), files);
    assert.deepEqual(receipt('prepare', prepare, src), prepared);
    assert.deepEqual(receipt('review', prior.review, src), prior);
    assert.deepEqual(source(src.tag), src);
    readDraft();
    const result = api(draftPath, '-X', 'PATCH', '-F', 'draft=false', '-f', 'make_latest=true');
    assert.equal(result.draft, false);
    summary('Published assets: ' + JSON.stringify(assets));
  }
}
