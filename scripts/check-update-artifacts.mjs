import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import yaml from 'js-yaml';

// Validate the exact set to upload together. Do not regenerate a manifest from
// different installer bytes or mix artifacts from two runs of the same version.
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const directory = resolve(process.argv[2] ?? `dist/release/${pkg.version}`);
const manifest = yaml.load(readFileSync(resolve(directory, 'latest.yml'), 'utf8'));
if (manifest.version !== pkg.version || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
  throw new Error('Update manifest must match the stable package.json version');
}
if (!Array.isArray(manifest.files) || manifest.files.length !== 1) throw new Error('Expected one Windows x64 NSIS update artifact');
for (const file of manifest.files) {
  const expected = `Iris-${pkg.version}-setup.exe`;
  if (file.url !== expected || basename(file.url) !== file.url) throw new Error('Unexpected update artifact path');
  const artifact = resolve(directory, file.url);
  const bytes = readFileSync(artifact);
  const hash = createHash('sha512').update(bytes).digest('base64');
  if (hash !== file.sha512 || bytes.length !== file.size) throw new Error(`Checksum/size mismatch: ${file.url}`);
  if (manifest.path !== file.url || manifest.sha512 !== hash) throw new Error('Legacy manifest fields disagree');
  if (statSync(`${artifact}.blockmap`).size === 0) throw new Error('Empty blockmap');
}
console.log(`Verified Windows update artifacts for ${pkg.version} in ${directory}`);
