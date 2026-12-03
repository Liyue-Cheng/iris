/**
 * @file electron.vite.config.ts
 * @purpose electron-vite config for the three processes (main / preload /
 *   renderer). Scaffold ported from Marina (E:\projects\terminal).
 *
 * Key points:
 * - Entries: src/main/index.ts, src/preload/index.ts, src/renderer/index.html
 * - Shared types live in src/shared/, exposed via the @shared/* alias
 * - main / preload run in Node (native deps externalized); renderer in browser
 * - Dev port is probed at config-load time: Windows Hyper-V/WinNAT reserves
 *   large port ranges and Vite only auto-falls-back on EADDRINUSE, not EACCES,
 *   so we pick a bindable port ourselves (logic ported verbatim from Marina).
 */
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

/** Probe whether a port is bindable on 127.0.0.1 (short-lived child process). */
function tryListen(port: number): boolean {
  const script = `
    const net = require('net');
    const srv = net.createServer();
    let done = false;
    srv.once('error', () => { if (!done) { done = true; process.exit(1); } });
    srv.once('listening', () => {
      if (done) return;
      done = true;
      srv.close(() => process.exit(0));
    });
    srv.listen(${port}, '127.0.0.1');
    setTimeout(() => { if (!done) { done = true; process.exit(2); } }, 400);
  `;
  try {
    execFileSync(process.execPath, ['-e', script], {
      stdio: 'ignore',
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

/** Pick the first bindable port from candidates spread across ranges that
 *  rarely collide with Win11 excluded port ranges. Override: IRIS_DEV_PORT. */
function pickDevPort(): number {
  const override = Number(process.env.IRIS_DEV_PORT);
  if (override) {
    if (tryListen(override)) return override;
    console.warn(
      `[electron-vite] IRIS_DEV_PORT=${override} is not bindable (reserved or in use), falling back to candidates`,
    );
  }
  const candidates = [17273, 9273, 7273, 3273, 8273, 5173];
  for (const p of candidates) {
    if (tryListen(p)) return p;
  }
  console.warn(
    `[electron-vite] no candidate port bindable — check \`netsh interface ipv4 show excludedportrange protocol=tcp\` and set IRIS_DEV_PORT`,
  );
  return candidates[0]!;
}

const DEV_SERVER_PORT = pickDevPort();

/**
 * One id for main, preload and renderer of this build (src/shared/build-info.ts).
 * Evaluated once per electron-vite run, so all three bundles agree.
 */
function gitShortSha(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 3000 }).trim();
  } catch {
    return 'nogit';
  }
}
const BUILD_DEFINE = {
  __IRIS_BUILD_ID__: JSON.stringify(`${new Date().toISOString()}/${gitShortSha()}`),
};

export default defineConfig({
  main: {
    define: BUILD_DEFINE,
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@main': resolve('src/main'),
      },
    },
    build: {
      outDir: 'out/main',
      rollupOptions: {
        // Two entries: `index` is the featherweight single-instance gate; the
        // single-instance loser loads nothing else. `app-main` is the real
        // backend, lazily imported by the winner. Naming it as an entry (rather
        // than letting it fall out as a hashed chunk under chunks/) keeps it at
        // out/main/app-main.js, so app-main's __dirname stays out/main and its
        // '../preload' / '../renderer' relative paths resolve correctly.
        input: {
          index: resolve('src/main/index.ts'),
          'app-main': resolve('src/main/app-main.ts'),
          'agent-worker': resolve('src/main/agent-worker.ts'),
        },
      },
    },
  },
  preload: {
    define: BUILD_DEFINE,
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
      },
    },
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') },
      },
    },
  },
  renderer: {
    define: BUILD_DEFINE,
    root: 'src/renderer',
    plugins: [react()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer'),
        // Radix modals call `hideOthers` from `aria-hidden`; the upstream
        // traversal stamps attributes inside the editor because CodeMirror's
        // live region lives in every code block. The boundary-aware shim
        // treats an editing surface as one opaque node (issue 2026-11-28).
        'aria-hidden': resolve('src/renderer/lib/aria-hidden-boundary.ts'),
      },
    },
    build: {
      // Absolute path: a relative outDir would be resolved against the
      // renderer root's parent chain and can escape the project dir (this
      // bit Marina once — renderer output landed outside the repo).
      outDir: resolve('out/renderer'),
      emptyOutDir: true,
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') },
      },
    },
    server: {
      // Pin IPv4: default localhost may resolve to ::1 first and hit
      // Windows IPv6 reserved-port EACCES.
      host: '127.0.0.1',
      port: DEV_SERVER_PORT,
      // We already probed the port; fail loudly instead of silently moving.
      strictPort: true,
    },
  },
});
