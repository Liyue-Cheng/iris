/**
 * Program Status Protocol (OSC 7501, spec rev 0.4) — payload parser and the
 * per-terminal record store.
 *
 * Everything a program writes is untrusted input that already controls the
 * screen, so this module follows the spec's rules literally:
 * - a malformed pair is skipped and the rest of the report still applies;
 * - a report that breaks a limit (or carries broken base64 / a control
 *   character) is discarded whole, before any record is touched;
 * - a report replaces its record completely — a key left out is gone;
 * - `working` and `blocked` die with the program (exit or OSC 133 A),
 *   `done`, `error` and `idle` stay until replaced or cleared;
 * - the terminal shows the most demanding record
 *   (`blocked > error > working > done > idle`, ties → most recent).
 */
import type {
  ProgramStatusKind,
  ProgramStatusSnapshot,
  ProgramStatusState,
} from '@shared/types';

export const PROGRAM_STATUS_MAX_SEQUENCE_BYTES = 4096;
export const PROGRAM_STATUS_MAX_KEY_BYTES = 16;
export const PROGRAM_STATUS_MAX_RECORDS = 256;

const MAX_MSG_ENCODED = 2732;
const MAX_MSG_DECODED = 2048;
const MAX_TITLE_ENCODED = 256;
const MAX_TITLE_DECODED = 192;
const MAX_APP = 32;
const MAX_ID_BYTES = 128;
const MAX_ID_DEPTH = 8;
const MAX_ID_SEGMENT = 32;

const STATES: readonly ProgramStatusState[] = ['idle', 'working', 'blocked', 'done', 'error'];
const KINDS: readonly ProgramStatusKind[] = ['permission', 'question', 'auth'];
const KEY_CHARS = /^[a-z]+$/;
const VALUE_CHARS = /^[A-Za-z0-9_.,+/=-]*$/;
const ID_SEGMENT = /^[A-Za-z0-9_.+-]+$/;
const APP_CHARS = /^[A-Za-z0-9_.+-]+$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

export type ProgramStatusMessage =
  | { type: 'query' }
  | { type: 'invalid' }
  | { type: 'clear'; id: string | null }
  | {
      type: 'report';
      id: string | null;
      state: ProgramStatusState;
      kind?: ProgramStatusKind;
      progress?: number;
      app?: string;
      title?: string;
      msg?: string;
    };

/**
 * Parse the OSC payload (everything after `ESC ] 7501 ;`, before the
 * terminator). `?` is the feature-detection query; anything else is a report.
 */
export function parseProgramStatusPayload(payload: string): ProgramStatusMessage {
  if (payload === '?') return { type: 'query' };
  // The limit covers the whole sequence; the fixed wrapper is ~12 bytes, so
  // the payload alone at 4096 is already over. Discard before parsing.
  if (Buffer.byteLength(payload, 'utf8') >= PROGRAM_STATUS_MAX_SEQUENCE_BYTES) {
    return { type: 'invalid' };
  }

  const fields = new Map<string, string>();
  for (const rawPair of payload.split(':')) {
    const pair = rawPair.trim();
    if (pair === '') continue;
    const equals = pair.indexOf('=');
    if (equals === -1) continue;
    const key = pair.slice(0, equals).trim();
    const value = pair.slice(equals + 1).trim();
    if (key === '' || !KEY_CHARS.test(key)) continue;
    // A key long enough to break the limit discards the whole report; a bad
    // value merely makes its pair malformed.
    if (Buffer.byteLength(key, 'utf8') > PROGRAM_STATUS_MAX_KEY_BYTES) return { type: 'invalid' };
    if (!VALUE_CHARS.test(value)) continue;
    fields.set(key, value);
  }

  const stateValue = fields.get('state');
  if (stateValue === undefined) return { type: 'invalid' };
  const parsedId = parseId(fields.get('id'));
  if (parsedId === null) return { type: 'invalid' };
  if (stateValue === 'clear') return { type: 'clear', id: parsedId ?? null };
  if (!isState(stateValue)) return { type: 'invalid' };

  const message: Extract<ProgramStatusMessage, { type: 'report' }> = {
    type: 'report',
    id: parsedId ?? null,
    state: stateValue,
  };

  if (stateValue === 'blocked') {
    const kind = fields.get('kind');
    if (kind !== undefined && isKind(kind)) message.kind = kind;
  }

  if (stateValue === 'working' || stateValue === 'blocked') {
    const progress = fields.get('progress');
    if (progress !== undefined && /^\d{1,3}$/.test(progress)) {
      const value = Number(progress);
      if (value <= 100) message.progress = value;
    }
  }

  const app = fields.get('app');
  if (app !== undefined && APP_CHARS.test(app) && Buffer.byteLength(app, 'utf8') <= MAX_APP) {
    message.app = app;
  }

  const title = readText('title', fields.get('title'), MAX_TITLE_ENCODED, MAX_TITLE_DECODED);
  if (title === INVALID) return { type: 'invalid' };
  if (title !== undefined) message.title = title;

  const msg = readText('msg', fields.get('msg'), MAX_MSG_ENCODED, MAX_MSG_DECODED);
  if (msg === INVALID) return { type: 'invalid' };
  if (msg !== undefined) message.msg = msg;

  return message;
}

/** Terminal's answer to `OSC 7501 ; ?` — the states and kinds Iris accepts. */
export function programStatusReply(): string {
  return '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\';
}

interface StoredRecord {
  state: ProgramStatusState;
  kind?: ProgramStatusKind;
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
  updatedAt: number;
}

const ROOT = '';

const RANK: Record<ProgramStatusState, number> = {
  blocked: 4,
  error: 3,
  working: 2,
  done: 1,
  idle: 0,
};

/** Per-terminal record set: one record per id, root at `''`. */
export class ProgramStatusTracker {
  private readonly records = new Map<string, StoredRecord>();

  apply(message: ProgramStatusMessage, now = Date.now()): void {
    if (message.type === 'clear') {
      this.clear(message.id);
      return;
    }
    if (message.type !== 'report') return;
    const key = message.id ?? ROOT;
    if (!this.records.has(key) && this.records.size >= PROGRAM_STATUS_MAX_RECORDS) {
      this.evictLeastRecent(key);
    }
    const record: StoredRecord = { state: message.state, updatedAt: now };
    if (message.kind !== undefined) record.kind = message.kind;
    if (message.progress !== undefined) record.progress = message.progress;
    if (message.app !== undefined) record.app = message.app;
    if (message.title !== undefined) record.title = message.title;
    if (message.msg !== undefined) record.msg = message.msg;
    this.records.set(key, record);
  }

  /**
   * `working` and `blocked` describe a live program: drop them on process exit
   * and on a new shell prompt. Settled results stay for the user to find.
   */
  dropLive(): void {
    for (const [key, record] of this.records) {
      if (record.state === 'working' || record.state === 'blocked') this.records.delete(key);
    }
  }

  clearAll(): void {
    this.records.clear();
  }

  recordCount(): number {
    return this.records.size;
  }

  hasRecord(id: string): boolean {
    return this.records.has(id);
  }

  /** The record the terminal currently shows, or null when none is stored. */
  snapshot(): ProgramStatusSnapshot | null {
    let bestKey: string | null = null;
    let best: StoredRecord | null = null;
    for (const [key, record] of this.records) {
      if (best === null) {
        bestKey = key;
        best = record;
        continue;
      }
      const delta = RANK[record.state] - RANK[best.state];
      if (delta > 0 || (delta === 0 && record.updatedAt > best.updatedAt)) {
        bestKey = key;
        best = record;
      }
    }
    if (best === null || bestKey === null) return null;
    const snapshot: ProgramStatusSnapshot = { state: best.state, updatedAt: best.updatedAt };
    if (best.kind !== undefined) snapshot.kind = best.kind;
    if (best.progress !== undefined) snapshot.progress = best.progress;
    const app = this.appFor(bestKey);
    if (app !== undefined) snapshot.app = app;
    if (bestKey !== ROOT) snapshot.id = bestKey;
    if (best.msg !== undefined) snapshot.msg = best.msg;
    return snapshot;
  }

  private clear(id: string | null): void {
    if (id === null) {
      this.records.clear();
      return;
    }
    const prefix = `${id}/`;
    for (const key of this.records.keys()) {
      if (key === id || key.startsWith(prefix)) this.records.delete(key);
    }
  }

  private evictLeastRecent(exclude: string): void {
    let victim: string | null = null;
    let oldest = Number.POSITIVE_INFINITY;
    for (const [key, record] of this.records) {
      if (key === exclude) continue;
      if (record.updatedAt < oldest) {
        oldest = record.updatedAt;
        victim = key;
      }
    }
    if (victim !== null) this.records.delete(victim);
  }

  /** A record without app takes it from its nearest ancestor that has one. */
  private appFor(key: string): string | undefined {
    let current: string | null = key;
    while (current !== null) {
      const record = this.records.get(current);
      if (record?.app !== undefined) return record.app;
      if (current === ROOT) return undefined;
      const slash = current.lastIndexOf('/');
      current = slash === -1 ? ROOT : current.slice(0, slash);
    }
    return undefined;
  }
}

const INVALID = Symbol('invalid');

function readText(
  key: 'title' | 'msg',
  raw: string | undefined,
  maxEncoded: number,
  maxDecoded: number,
): string | undefined | typeof INVALID {
  if (raw === undefined) return undefined;
  if (Buffer.byteLength(raw, 'utf8') > maxEncoded) return INVALID;
  const text = decodeBase64Strict(raw);
  if (text === null) return INVALID;
  if (Buffer.byteLength(text, 'utf8') > maxDecoded) return INVALID;
  // Values are single-line by contract; the decoder already rejects controls.
  void key;
  return text;
}

/** Standard base64 of UTF-8, padding optional. Null when it does not decode. */
function decodeBase64Strict(raw: string): string | null {
  const body = raw.replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(body)) return null;
  if (body.length % 4 === 1) return null;
  const bytes = Buffer.from(body, 'base64');
  if (bytes.toString('base64').replace(/=+$/, '') !== body) return null;
  const text = bytes.toString('utf8');
  if (CONTROL_CHARS.test(text)) return null;
  // Buffer substitutes U+FFFD for malformed UTF-8; refuse that too.
  if (!Buffer.from(text, 'utf8').equals(bytes)) return null;
  return text;
}

function isState(value: string): value is ProgramStatusState {
  return (STATES as readonly string[]).includes(value);
}

function isKind(value: string): value is ProgramStatusKind {
  return (KINDS as readonly string[]).includes(value);
}

/** undefined = absent (root), null = malformed. */
function parseId(raw: string | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (Buffer.byteLength(raw, 'utf8') > MAX_ID_BYTES) return null;
  const segments = raw.split('/');
  if (segments.length === 0 || segments.length > MAX_ID_DEPTH) return null;
  for (const segment of segments) {
    if (segment.length === 0 || segment.length > MAX_ID_SEGMENT) return null;
    if (!ID_SEGMENT.test(segment)) return null;
  }
  return raw;
}
