// electron-builder, cleanup, signing and packaged smoke tests must agree on this path.
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function buildRoot(projectDir) {
  const local = join(homedir(), 'Developer', 'builds', 'iris');
  if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS === 'true' ||
      !existsSync(join(local, '.iris-local-builds'))) {
    return resolve(projectDir, 'dist', 'release');
  }
  // A release clone and a development checkout can package the same version concurrently.
  const checkout = createHash('sha256').update(realpathSync(projectDir)).digest('hex').slice(0, 12);
  return join(local, checkout);
}

export function buildOutput(projectDir, version) {
  if (!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/.test(version)) throw new Error('Invalid build version');
  return join(buildRoot(projectDir), version);
}

export default ({ projectDir }) => ({
  directories: { output: join(buildRoot(projectDir), '${version}') },
});
