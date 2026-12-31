import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = fileURLToPath(new URL('./release-artifacts.mjs', import.meta.url));
const sha = 'a'.repeat(40);
import { checkDraft } from './release-github.mjs';

test('reject replaced attachment or public draft', () => {
  const draft = { draft: true, prerelease: false, tag_name: 'v1.2.3', assets: [{ id: 10, name: 'app', state: 'uploaded' }] };
  checkDraft(draft, draft.tag_name, { app: '10' });
  assert.throws(() => checkDraft(draft, draft.tag_name, { app: '11' }));
  assert.throws(() => checkDraft({ ...draft, draft: false }, draft.tag_name, { app: '10' }));
});

function fixture(dual) {
  const root = mkdtempSync(join(tmpdir(), 'iris-release-check-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  const targets = { windows: ['Iris-1.2.3-setup.exe', 'Iris-1.2.3-setup.exe.blockmap', 'Iris-1.2.3-portable.exe', 'latest.yml'] };
  if (dual) targets.macos = ['Iris-1.2.3-arm64.dmg'];
  const installer = Buffer.from('installer');
  const hash = createHash('sha512').update(installer).digest('base64');
  const manifest = { version: '1.2.3', files: [{ url: 'Iris-1.2.3-setup.exe', size: installer.length, sha512: hash }],
    path: 'Iris-1.2.3-setup.exe', sha512: hash };
  for (const [target, names] of Object.entries(targets)) {
    const files = names.map(name => {
      const bytes = name === 'latest.yml' ? Buffer.from(JSON.stringify(manifest)) : installer;
      writeFileSync(join(root, name), bytes);
      return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    writeFileSync(join(root, `provenance-${target}.json`), JSON.stringify({ version: '1.2.3', sha, target, run: '42', attempt: '2', tag: 'v1.2.3',
      arch: target === 'windows' ? 'x64' : 'arm64', files,
      checks: { appSignature: true, dmgSignature: true, team: true, notarized: true, stapled: true, gatekeeper: true, smoke: true } }));
  }
  return { root };
}

for (const scenario of ['complete', 'missing', 'tampered', 'wrong-sha', 'mixed-run', 'extra', 'macos-artifact', 'bad-update-manifest',
  'dual-complete', 'dual-missing', 'dual-extra', 'dual-tampered', 'dual-arch', 'dual-attempt', 'dual-signature', 'dual-notary']) {
  test(`release collector: ${scenario}`, () => {
    const dual = scenario.startsWith('dual-');
    const { root } = fixture(dual);
    const cwd = mkdtempSync(join(tmpdir(), 'iris-release-cwd-'));
    try {
      writeFileSync(join(cwd, 'package.json'), readFileSync(join(root, 'package.json')));
      rmSync(join(root, 'package.json'));
      if (dual) {
        const dmg = join(root, 'Iris-1.2.3-arm64.dmg');
        const path = join(root, 'provenance-macos.json');
        const record = JSON.parse(readFileSync(path));
        if (scenario === 'dual-missing') rmSync(dmg);
        if (scenario === 'dual-extra') writeFileSync(join(root, 'foo.zip'), 'extra');
        if (scenario === 'dual-tampered') writeFileSync(dmg, 'changed');
        if (scenario === 'dual-arch') record.arch = 'x64';
        if (scenario === 'dual-attempt') record.attempt = '1';
        if (scenario === 'dual-signature') record.checks.appSignature = false;
        if (scenario === 'dual-notary') delete record.checks.notarized;
        writeFileSync(path, JSON.stringify(record));
      }
      if (scenario === 'missing') rmSync(join(root, 'Iris-1.2.3-portable.exe'));
      if (scenario === 'tampered') writeFileSync(join(root, 'Iris-1.2.3-setup.exe'), 'changed');
      if (scenario === 'extra') writeFileSync(join(root, 'old-installer.exe'), 'stale');
      if (scenario === 'macos-artifact') writeFileSync(join(root, 'Iris-1.2.3-arm64.dmg'), 'out of release scope');
      if (scenario === 'mixed-run') {
        const path = join(root, 'provenance-windows.json');
        const record = JSON.parse(readFileSync(path)); record.run = '41';
        writeFileSync(path, JSON.stringify(record));
      }
      if (scenario === 'bad-update-manifest') {
        const manifestPath = join(root, 'latest.yml');
        const manifest = JSON.parse(readFileSync(manifestPath));
        manifest.files[0].sha512 = 'incorrect';
        const bytes = Buffer.from(JSON.stringify(manifest));
        writeFileSync(manifestPath, bytes);
        const path = join(root, 'provenance-windows.json');
        const record = JSON.parse(readFileSync(path));
        const file = record.files.find(file => file.name === 'latest.yml');
        file.size = bytes.length;
        file.sha256 = createHash('sha256').update(bytes).digest('hex');
        writeFileSync(path, JSON.stringify(record));
      }
      const result = spawnSync(process.execPath, [script, 'verify', root, dual ? 'windows-macos' : 'windows'], { cwd, encoding: 'utf8',
        env: { ...process.env, RELEASE_SHA: scenario === 'wrong-sha' ? 'b'.repeat(40) : sha, GITHUB_OUTPUT: '', GITHUB_RUN_ID: '99', RELEASE_RUN: '42', RELEASE_ATTEMPT: '2' } });
      assert.equal(result.error, undefined);
      if (scenario === 'complete' || scenario === 'dual-complete') assert.equal(result.status, 0, result.stderr);
      else assert.notEqual(result.status, 0, 'invalid release must fail closed');
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
