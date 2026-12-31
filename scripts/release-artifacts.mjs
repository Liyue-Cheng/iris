// Record build provenance and validate the exact bytes promoted to a Release.
import { fingerprint, verifyFiles } from './release-files.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const groups = {
  windows: [`Iris-${version}-setup.exe`, `Iris-${version}-setup.exe.blockmap`, `Iris-${version}-portable.exe`, 'latest.yml'],
};
const [mode, argument, platforms = 'windows'] = process.argv.slice(2);
if (!['windows', 'windows-macos'].includes(platforms)) throw new Error('Invalid platforms');
const run = process.env.RELEASE_RUN ?? process.env.GITHUB_RUN_ID;
const attempt = process.env.RELEASE_ATTEMPT ?? process.env.GITHUB_RUN_ATTEMPT;
if (![run, attempt].every(x => /^[1-9]\d*$/.test(x))) throw new Error('Missing build batch');
if (mode === 'record') {
  if (argument !== 'windows' || platforms !== 'windows') throw new Error('Unknown build target');
  const directory = resolve(`dist/release/${version}`);
  const provenance = { version, sha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    target: argument, node: process.version, arch: process.arch,
    tag: `v${version}`, run, attempt,
    files: groups[argument].map(name => fingerprint(directory, name)) };
  writeFileSync(join(directory, `provenance-${argument}.json`), JSON.stringify(provenance, null, 2) + '\n');
} else if (mode === 'verify') {
  const directory = resolve(argument);
  const sha = process.env.RELEASE_SHA;
  const files = verifyFiles(directory, { version, sha, run, attempt }, platforms === 'windows-macos');
  execFileSync(process.execPath, [fileURLToPath(new URL('./check-update-artifacts.mjs', import.meta.url)), directory], { stdio: 'inherit' });
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `files=${JSON.stringify(files)}\n`);
  console.log(`Verified complete release ${version} at ${sha}`);
} else throw new Error('Usage: release-artifacts.mjs record TARGET | verify DIRECTORY');
