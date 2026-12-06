import type { AppUpdateState } from '@shared/app-update';
import { classifyUpdateError, isDownloadFailure, isNewerStable } from '@shared/app-update';

export interface UpdateRelease { version: string; notes: string }
export interface UpdateProgress {
  percent: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
}
export interface UpdateBackend {
  check(): Promise<UpdateRelease | null>;
  download(onProgress: (progress: UpdateProgress) => void): Promise<void>;
  cancel(): void;
  install(): void;
}

/** One process-wide state machine; no renderer can start a second operation. */
export class UpdateService {
  private state: AppUpdateState;
  private busy = false;
  private downloaded = false;
  private cancelRequested = false;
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
    } catch (failure) {
      this.set({ phase: 'error', error: classifyUpdateError(failure, 'check') });
    } finally {
      this.busy = false;
      this.set({ lastCheckedAt: Date.now() });
    }
  }

  async download(): Promise<void> {
    const retryable = this.state.phase === 'available'
      || (this.state.phase === 'error' && isDownloadFailure(this.state.error));
    if (this.busy || this.state.mode !== 'install' || !this.state.version || this.downloaded || !retryable) return;
    this.busy = true;
    this.cancelRequested = false;
    this.set({ phase: 'downloading', percent: 0, transferred: 0, error: undefined });
    try {
      await this.backend.download((progress) => {
        this.set({
          percent: Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, progress.percent)) : this.state.percent,
          transferred: progress.transferred,
          total: progress.total,
          bytesPerSecond: progress.bytesPerSecond,
        });
      });
      this.downloaded = true;
      this.set({ phase: 'downloaded', percent: 100 });
    } catch (failure) {
      if (this.cancelRequested) {
        this.set({
          phase: 'available', percent: undefined, transferred: undefined, total: undefined,
          bytesPerSecond: undefined, error: undefined,
        });
      } else {
        this.set({ phase: 'error', error: classifyUpdateError(failure, 'download') });
      }
    } finally {
      this.busy = false;
      this.cancelRequested = false;
    }
  }

  /** User-initiated abort; leaves the update available for a later attempt. */
  cancelDownload(): void {
    if (!this.busy || this.state.phase !== 'downloading') return;
    this.cancelRequested = true;
    this.backend.cancel();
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
    } catch (failure) {
      this.set({ phase: 'downloaded', error: classifyUpdateError(failure, 'install') });
    } finally { this.busy = false; }
  }

  installFailed(): void { this.set({ phase: 'downloaded', error: 'install' }); }
}
