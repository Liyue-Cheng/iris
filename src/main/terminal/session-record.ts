import type { IDisposable, IPty } from 'node-pty';
import type { TerminalSessionInfo } from '@shared/types';
import type { SessionActivityController } from './session-activity';
import type { TerminalOutputPump } from './output-pump';
import type { TerminalMirror } from './terminal-mirror';
import type { TerminalFlowController } from './flow-controller';
import type { TerminalFlightRecorder } from './flight-recorder';
import type { TerminalProcessState } from '@shared/terminal/process-reducer';
import type { ProgramStatusTracker } from './program-status';

export interface SessionRecord {
  info: TerminalSessionInfo;
  pty: IPty | null;
  disposables: IDisposable[];
  output: TerminalOutputPump;
  activity: SessionActivityController;
  mirror: TerminalMirror;
  flow: TerminalFlowController;
  outputAttachmentId: string | null;
  recorder: TerminalFlightRecorder;
  processState: TerminalProcessState;
  closePromise: Promise<void> | null;
  stopPromise?: Promise<boolean>;
  /** A failed stop must not let a still-running client escape on retry. */
  pendingClients?: number[];
  /** OSC 7501 records, present only for commands configured to report. */
  programStatusTracker?: ProgramStatusTracker;
}
