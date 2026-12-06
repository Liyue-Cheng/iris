// Record build provenance and validate the exact bytes promoted to a Release.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const groups = {
  windows: [`Iris-${version}-setup.exe`, `Iris-${version}-setup.exe.blockmap`, `Iris-${version}-portable.exe`, 'latest.yml'],
  'macos-arm64': [`Iris-${version}-arm64.dmg`, `Iris-${version}-arm64.zip`],
  'macos-x64': [`Iris-${version}-x64.dmg`, `Iris-${version}-x64.zip`],
};
const [mode, argument] = process.argv.slice(2);
const fingerprint = (directory, name) => {
  const path = join(directory, name);
  if (!statSync(path).isFile()) throw new Error(`Not a file: ${name}`);
  const bytes = readFileSync(path);
  if (!bytes.length) throw new Error(`Empty artifact: ${name}`);
  return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};
if (mode === 'record') {
  if (!Object.hasOwn(groups, argument)) throw new Error('Unknown build target');
  const directory = resolve(`dist/release/${version}`);
  const provenance = { version, sha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    target: argument, node: process.version, arch: process.arch,
    run: process.env.GITHUB_RUN_ID ?? null,
    files: groups[argument].map(name => fingerprint(directory, name)) };
  writeFileSync(join(directory, `provenance-${argument}.json`), JSON.stringify(provenance, null, 2) + '\n');
} else if (mode === 'verify') {
  const directory = resolve(argument);
  const sha = process.env.RELEASE_SHA;
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('RELEASE_SHA must be an exact commit');
  const expected = Object.entries(groups).flatMap(([target, files]) => [...files, `provenance-${target}.json`]).sort();
  const actual = readdirSync(directory).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Unexpected release file set: ${actual.join(', ')}`);
  for (const [target, names] of Object.entries(groups)) {
    const provenance = JSON.parse(readFileSync(join(directory, `provenance-${target}.json`), 'utf8'));
    if (provenance.sha !== sha || provenance.version !== version || provenance.target !== target ||
        provenance.run !== process.env.GITHUB_RUN_ID) throw new Error(`Mismatched provenance: ${target}`);
    const files = names.map(name => fingerprint(directory, name));
    if (JSON.stringify(files) !== JSON.stringify(provenance.files)) throw new Error(`Artifact checksum mismatch: ${target}`);
  }
  execFileSync(process.execPath, [fileURLToPath(new URL('./check-update-artifacts.mjs', import.meta.url)), directory], { stdio: 'inherit' });
  console.log(`Verified complete release ${version} at ${sha}`);
} else throw new Error('Usage: release-artifacts.mjs record TARGET | verify DIRECTORY');
