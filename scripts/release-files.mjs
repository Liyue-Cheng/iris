// Record build provenance and validate the exact bytes promoted to a Release.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

export const fingerprint = (directory, name) => {
  const path = join(directory, name);
  if (!lstatSync(path).isFile()) throw new Error(`Not a file: ${name}`);
  const bytes = readFileSync(path);
  if (!bytes.length) throw new Error(`Empty artifact: ${name}`);
  return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};

export function verifyFiles(directory, { version, sha, run, attempt }, dual) {
  const groups = {
    windows: [`Iris-${version}-setup.exe`, `Iris-${version}-setup.exe.blockmap`, `Iris-${version}-portable.exe`, 'latest.yml'],
  };
  if (dual) groups.macos = [`Iris-${version}-arm64.dmg`];
  if (![run, attempt].every(x => /^[1-9]\d*$/.test(x))) throw new Error('Missing build batch');
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('RELEASE_SHA must be an exact commit');
  const expected = Object.entries(groups).flatMap(([target, files]) => [...files, `provenance-${target}.json`]).sort();
  const actual = readdirSync(directory).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Unexpected release file set: ${actual.join(', ')}`);
  for (const [target, names] of Object.entries(groups)) {
    const provenance = JSON.parse(readFileSync(join(directory, `provenance-${target}.json`), 'utf8'));
    if (provenance.sha !== sha || provenance.version !== version || provenance.target !== target ||
        provenance.run !== run || provenance.attempt !== attempt || provenance.tag !== `v${version}` ||
        provenance.arch !== (target === 'windows' ? 'x64' : 'arm64')) throw new Error(`Mismatched provenance: ${target}`);
    if (target === 'macos') {
      for (const check of ['appSignature', 'dmgSignature', 'team', 'notarized', 'stapled', 'gatekeeper', 'smoke']) {
        if (provenance.checks?.[check] !== true) throw new Error(`Missing Mac check: ${check}`);
      }
    }
    const files = names.map(name => fingerprint(directory, name));
    if (JSON.stringify(files) !== JSON.stringify(provenance.files)) throw new Error(`Artifact checksum mismatch: ${target}`);
  }
  return expected.map(name => fingerprint(directory, name));
}
