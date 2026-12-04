// Exercise the production preload and terminal I/O through a real contextBridge.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'iris-ipc-bridge-'));
await Promise.all([
  build({
    entryPoints: [join(root, 'scripts/fixtures/ipc-bridge-probe.ts')],
    outfile: join(temporary, 'probe.cjs'), bundle: true, platform: 'node', format: 'cjs',
    external: ['electron'], tsconfig: join(root, 'tsconfig.node.json'),
  }),
  build({
    entryPoints: [join(root, 'src/preload/index.ts')],
    outfile: join(temporary, 'preload.mjs'), bundle: true, platform: 'node', format: 'esm',
    external: ['electron'], tsconfig: join(root, 'tsconfig.preload.json'),
  }),
  build({
    entryPoints: [join(root, 'scripts/fixtures/ipc-bridge-renderer.ts')],
    outfile: join(temporary, 'renderer.js'), bundle: true, platform: 'browser', format: 'iife',
    tsconfig: join(root, 'tsconfig.web.json'),
  }),
]);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), [join(temporary, 'probe.cjs')], {
  env, windowsHide: true, stdio: 'inherit',
});
const deadline = setTimeout(() => { child.kill(); process.exitCode = 1; }, 35_000);
child.on('error', error => { clearTimeout(deadline); console.error(error); process.exitCode = 1; });
child.on('exit', code => {
  clearTimeout(deadline);
  console.log(`IPC bridge diagnostic: ${temporary}`);
  process.exitCode = code ?? 1;
});
