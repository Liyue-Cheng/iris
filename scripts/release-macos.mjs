// Run from an audited checkout. The signing identity and notary profile stay on this Mac.
import { buildOutput } from './build-output.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { repo, gh, api, id, receipt, source, checkDraft, upload } from './release-github.mjs';
import { fingerprint } from './release-files.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  run: { type: 'string' }, attempt: { type: 'string' },
} });
assert.equal(positionals.length, 1, 'Usage: npm run release:mac -- vX.Y.Z [--run N --attempt N]');
const [tag] = positionals;
assert.match(tag, /^v\d+\.\d+\.\d+$/);
assert.equal(process.platform + '-' + process.arch, 'darwin-arm64');
assert.match(process.version, /^v24\./, 'Use native Node 24');
assert(process.stdin.isTTY, 'Interactive terminal required');
process.umask(0o022);
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const home = join(homedir(), 'Library/Application Support/IrisRelease');
const config = join(home, 'config.json');
assert(existsSync(config), 'Complete docs/macos-release.md first (missing local config.json)');
const { keychain, team, identity, profile } = json(config);
assert.match(identity, /^[A-F0-9]{40}$/);
assert.match(team, /^[A-Z0-9]{10}$/);
assert.match(profile, /^[\w.-]+$/);
assert(keychain.startsWith('/') && existsSync(keychain));
const env = Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'TERM', 'PATH']
  .filter(k => process.env[k]).map(k => [k, process.env[k]]));
// npm run prepends the checkout's node_modules/.bin. Do not resolve system tools there.
env.PATH = env.PATH.split(':').filter(dir => dir.startsWith('/') && !dir.includes('node_modules/.bin')).join(':');
const call = (cmd, args, opts = {}) => execFileSync(cmd, args, { env, encoding: 'utf8', ...opts })?.trim();
const run = (cmd, ...args) => call(cmd, args, { stdio: 'inherit' });
const git = (...args) => call('git', args);
const lock = () => run('security', 'lock-keychain', keychain);
async function confirm(message) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(message + ' [yes/N] ')) === 'yes'; }
  finally { rl.close(); }
}
function selectBatch(src) {
  if (values.run || values.attempt) return { run: id(values.run), attempt: id(values.attempt) };
  const result = api(`actions/workflows/release.yml/runs?event=workflow_dispatch&branch=main&status=success&head_sha=${src.sha}&per_page=100`);
  const candidates = result.workflow_runs.filter(r => api(`actions/runs/${id(r.id)}/artifacts?name=prepare-${r.run_attempt}`)
    .artifacts.some(a => !a.expired));
  assert(result.total_count === result.workflow_runs.length && candidates.length === 1, 'Specify --run and --attempt from the preparation summary');
  return { run: id(candidates[0].id), attempt: id(candidates[0].run_attempt) };
}
lock();
assert.equal(gh('repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'), repo);
const src = source(tag);
assert.equal(git('rev-parse', 'HEAD'), src.sha, 'Check out the reviewed release commit first');
assert.equal(git('status', '--porcelain'), '', 'Start from a clean checkout');
const batch = selectBatch(src);
const prepared = receipt('prepare', batch, src);
const { version, sha } = src;
for (const v of [json('package.json').version, json('package-lock.json').version, json('package-lock.json').packages[''].version]) {
  assert.equal(v, version);
}
const root = resolve(home, tag, `${batch.run}-${batch.attempt}`);

const name = `Iris-${version}-arm64.dmg`;
const dmg = join(root, name);
const submitted = join(root, 'submitted.dmg');
const manifest = 'provenance-macos.json';
const statePath = join(root, 'state.json');
const state = existsSync(statePath) ? json(statePath) : { prepared, assets: {} };
assert.deepEqual(state.prepared, prepared);
mkdirSync(root, { recursive: true, mode: 0o700 });
const work = state.work ?? mkdtempSync(join(root, 'source-'));
assert(work.startsWith(root + '/source-'));
state.work = work;
function save() {
  writeFileSync(statePath + '.tmp', JSON.stringify(state));
  renameSync(statePath + '.tmp', statePath);
}
function build() {
  run('git', 'clone', '--quiet', '--no-local', '--no-checkout', process.cwd(), work);
  process.chdir(work);
  run('git', 'checkout', '--detach', sha);
  run('npm', 'ci');
  call('npm', ['run', 'verify'], { stdio: 'inherit', env: { ...env, IRIS_TEST_COMMAND_PTY: '1' } });
  run('npm', 'run', 'licenses:check');
  for (const suite of ['terminal-session-manager', 'project-command']) {
    const query = `boolean(//testsuite[@name='src/main/${suite}.native.test.ts']/testcase[not(skipped or failure or error)])`;
    assert.equal(call('xmllint', ['--xpath', query, '.cache/ci/tests.xml']), 'true', suite);
  }
}
function signature(path, app) {
  run('codesign', '--verify', '--strict', ...(app ? ['--deep'] : []), path);
  const prefix = join(mkdtempSync(join(tmpdir(), 'iris-cert-')), 'cert');
  // codesign writes display output to stderr.
  const details = call('/bin/sh', ['-c', 'codesign -dvvv --extract-certificates="$1" "$2" 2>&1', 'sh', prefix, path]);
  assert(details.includes(`TeamIdentifier=${team}\n`) && details.includes('Authority=Developer ID Application:') && details.includes('Timestamp='));
  const leaf = call('openssl', ['x509', '-inform', 'DER', '-in', prefix + '0', '-fingerprint', '-sha1', '-noout']);
  assert.equal(leaf.split('=').pop().replaceAll(':', '').toUpperCase(), identity);
  if (app) {
    assert(details.includes('runtime') && details.includes('Identifier=com.liyue-cheng.iris\n'));
    const entitlements = call('codesign', ['-d', '--entitlements', ':-', path], { stdio: ['ignore', 'pipe', 'ignore'] });
    assert.match(entitlements, /allow-jit/);
    assert(!/get-task-allow<\/key>\s*<true/.test(entitlements));
    assert.equal(call('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path + '/Contents/Info.plist']), version);
  }
}
function sign() {
  const line = call('security', ['find-identity', '-v', '-p', 'codesigning', keychain])
    .split('\n').find(l => l.includes(identity));
  assert(line?.includes('"Developer ID Application:') && line.trim().endsWith(`(${team})"`), 'No matching Developer ID Application with private key');
  call('./node_modules/.bin/electron-builder', ['--mac', 'dmg', '--arm64', '--publish', 'never',
    `-c.mac.identity=${identity}`, '-c.mac.hardenedRuntime=true', '-c.mac.notarize=false', '-c.forceCodeSigning=true',
    '-c.mac.entitlements=build/iris-release.plist', '-c.mac.entitlementsInherit=build/iris-release.plist'],
    { env: { ...env, CSC_KEYCHAIN: keychain }, stdio: 'inherit' });
  const output = buildOutput(work, version);
  signature(join(output, 'mac-arm64/Iris.app'), true);
  const image = join(output, name);
  run('codesign', '--force', '--timestamp', '--keychain', keychain, '--sign', identity, image);
  signature(image, false);
  copyFileSync(image, submitted);
}
function notarize() {
  const notary = (...args) => JSON.parse(call('xcrun', ['notarytool', ...args, '--keychain-profile', profile,
    '--keychain', keychain, '--output-format', 'json']));
  if (!state.submission) {
    sign();
    state.hash = fingerprint(root, 'submitted.dmg').sha256;
    state.pending = true;
    save();
    state.submission = notary('submit', submitted, '--no-wait').id;
    assert.match(state.submission, /^[\da-f-]{36}$/i);
    state.pending = false;
    save();
  }
  assert.equal(fingerprint(root, 'submitted.dmg').sha256, state.hash);
  let result = notary('info', state.submission);
  if (result.status === 'In Progress') result = notary('wait', state.submission, '--timeout', '45m');
  if (result.status !== 'Accepted') {
    writeFileSync(join(root, 'notary-log.json'), JSON.stringify(notary('log', state.submission)));
    throw new Error('Notarization rejected. Inspect local notary-log.json');
  }
  copyFileSync(submitted, dmg);
  assert.equal(fingerprint(root, name).sha256, state.hash);
  run('xcrun', 'stapler', 'staple', dmg);
  state.final = fingerprint(root, name);
  save();
}
async function inspect() {
  assert.deepEqual(fingerprint(root, name), state.final);
  run('xcrun', 'stapler', 'validate', dmg);
  signature(dmg, false);
  run('spctl', '-a', '-t', 'open', '-vvv', '--context', 'context:primary-signature', dmg);
  run('hdiutil', 'verify', dmg);
  const volume = mkdtempSync(join(tmpdir(), 'iris-volume-'));
  run('hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', volume, dmg);
  try {
    const app = join(volume, 'Iris.app');
    signature(app, true);
    const exe = join(app, 'Contents/MacOS/Iris');
    const resources = join(app, 'Contents/Resources');
    const pty = join(resources, 'app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64');
    assert.equal(call('lipo', ['-archs', exe]), 'arm64');
    for (const file of ['pty.node', 'spawn-helper']) run('lipo', join(pty, file), '-verify_arch', 'arm64');
    run('/bin/test', '-x', join(pty, 'spawn-helper'));
    run('cmp', 'THIRD_PARTY_NOTICES.txt', join(resources, 'THIRD_PARTY_NOTICES.txt'));
    lock();
    run(process.execPath, 'scripts/smoke-packaged.mjs', exe, version);
  } finally {
    for (let retry = 0; ; retry++) {
      try { run('hdiutil', 'detach', volume); break; }
      catch (error) { if (retry >= 4) throw error; await delay(1500); }
    }
  }
  assert.deepEqual(fingerprint(root, name), state.final);
  writeFileSync(join(root, manifest), JSON.stringify({ version, tag, sha, ...batch, target: 'macos', arch: 'arm64',
    files: [state.final], checks: { appSignature: true, dmgSignature: true, team: true, notarized: true,
      stapled: true, gatekeeper: true, smoke: true } }, null, 2) + '\n');
}
async function handoff() {
  const digest = fingerprint(root, manifest).sha256;
  console.log(repo, tag, sha, batch, dmg, state.final, manifest, digest);
  const releases = JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`)).flat()
    .filter(r => r.tag_name === tag);
  assert(releases.length <= 1);
  if (releases.length) checkDraft(releases[0], tag, state.assets);
  if (state.draft) assert.equal(id(releases[0]?.id), state.draft);
  if (!await confirm(`Upload to ${releases.length ? 'draft ' + releases[0].id : 'a new draft'} and request review?`)) return;
  assert.deepEqual(source(tag), src);
  assert.deepEqual(receipt('prepare', batch, src), prepared);
  const draft = releases[0] ?? api('releases', '-X', 'POST', '-f', `tag_name=${tag}`, '-f', `name=Iris ${tag}`,
    '-F', 'draft=true', '-F', 'generate_release_notes=true');
  state.draft = id(draft.id);
  save();
  for (const file of [name, manifest]) {
    checkDraft(api(`releases/${state.draft}`), tag, state.assets);
    if (!state.assets[file]) {
      state.assets[file] = await upload(state.draft, file, join(root, file));
      save();
    }
  }
  checkDraft(api(`releases/${state.draft}`), tag, state.assets);
  const record = [batch.run, batch.attempt, state.draft, state.assets[name], state.assets[manifest], digest].join(':');
  console.log('Review record', record);
  gh('workflow', 'run', 'release.yml', '--repo', repo, '--ref', 'main', '-f', `tag=${tag}`,
    '-f', 'platforms=windows-macos', '-f', 'publish=false', '-f', `record=${record}`);
}
if (state.pending) throw new Error('Unknown submission result. Check notarytool history before recovery.');
if (!state.submission) build();
else process.chdir(work);
assert.equal(git('rev-parse', 'HEAD'), sha);
assert.equal(git('diff', 'HEAD', '--name-only'), '');
assert.deepEqual(source(tag), src);
assert.deepEqual(receipt('prepare', batch, src), prepared);
if (!state.final) {
  assert(await confirm(`${repo} ${tag} ${sha} ${identity} — unlock for signing/notarization?`));
  const abort = () => { lock(); process.exit(130); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, abort);
  try {
    run('security', 'unlock-keychain', keychain);
    notarize();
  } finally {
    lock();
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, abort);
  }
}
await inspect();
await handoff();
