import type { AppUpdateState } from '@shared/app-update';
import { isNewerStable } from '@shared/app-update';

export interface UpdateRelease { version: string; notes: string }
export interface UpdateBackend {
  check(): Promise<UpdateRelease | null>;
  download(onProgress: (percent: number) => void): Promise<void>;
  install(): void;
}

/** One process-wide state machine; no renderer can start a second operation. */
export class UpdateService {
  private state: AppUpdateState;
  private busy = false;
  private downloaded = false;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;

  constructor(
    mode: AppUpdateState['mode'], currentVersion: string,
    private readonly backend: UpdateBackend,
    private readonly publish: (state: AppUpdateState) => void,
    private readonly prepareInstall: () => Promise<boolean>,
  ) { this.state = { mode, currentVersion, phase: 'idle' }; }

  get(): AppUpdateState { return { ...this.state }; }
  private set(patch: Partial<AppUpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.publish(this.get());
  }

  schedule(enabled: boolean): void {
    const generation = ++this.generation;
    if (this.timer) clearTimeout(this.timer);
    if (!enabled || this.state.mode === 'disabled') return;
    const run = async (): Promise<void> => {
      await this.check();
      if (generation === this.generation) this.timer = setTimeout(() => { void run(); }, 6 * 60 * 60 * 1000);
    };
    this.timer = setTimeout(() => { void run(); }, 30_000);
  }

  async check(): Promise<void> {
    if (this.busy || this.downloaded || this.state.mode === 'disabled') return;
    this.busy = true;
    this.set({ phase: 'checking', error: undefined, installCanceled: false, version: undefined, notes: undefined });
    try {
      const release = await this.backend.check();
      if (release && isNewerStable(release.version, this.state.currentVersion)) {
        this.set({ phase: 'available', ...release });
      } else this.set({ phase: 'current' });
    } catch { this.set({ phase: 'error', error: 'check' }); }
    finally { this.busy = false; }
  }

  async download(): Promise<void> {
    if (this.busy || this.state.mode !== 'install' || !this.state.version || this.downloaded ||
        !(this.state.phase === 'available' || this.state.error === 'download')) return;
    this.busy = true;
    this.set({ phase: 'downloading', percent: 0, error: undefined });
    try {
      await this.backend.download((percent) => {
        if (Number.isFinite(percent)) this.set({ percent: Math.max(0, Math.min(100, percent)) });
      });
      this.downloaded = true;
      this.set({ phase: 'downloaded', percent: 100 });
    } catch { this.set({ phase: 'error', error: 'download' }); }
    finally { this.busy = false; }
  }

  async install(): Promise<void> {
    if (this.busy || !this.downloaded || this.state.mode !== 'install' || this.state.phase !== 'downloaded') return;
    this.busy = true;
    this.set({ phase: 'installing', error: undefined, installCanceled: false });
    try {
      if (!await this.prepareInstall()) {
        this.set({ phase: 'downloaded', installCanceled: true });
        return;
      }
      this.backend.install();
    } catch { this.set({ phase: 'downloaded', error: 'install' }); }
    finally { this.busy = false; }
  }

  installFailed(): void { this.set({ phase: 'downloaded', error: 'install' }); }
}
