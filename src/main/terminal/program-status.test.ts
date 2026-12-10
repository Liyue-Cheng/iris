/**
 * OSC 7501 Program Status (rev 0.4) — parser and record tracker.
 *
 * The parser is the boundary between untrusted program output and the pane's
 * stored records, so every rule in the spec's Syntax / Limits / States
 * sections gets a case here: malformed pairs are skipped, broken limits
 * discard the whole report, and a record is replaced whole.
 */
import { describe, expect, it } from 'vitest';
import {
  PROGRAM_STATUS_MAX_RECORDS,
  ProgramStatusTracker,
  parseProgramStatusPayload,
  programStatusReply,
} from './program-status';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

describe('parseProgramStatusPayload', () => {
  it('parses the canonical working report', () => {
    expect(parseProgramStatusPayload('state=working:app=codex')).toEqual({
      type: 'report',
      id: null,
      state: 'working',
      app: 'codex',
    });
  });

  it('recognizes the feature-detection query', () => {
    expect(parseProgramStatusPayload('?')).toEqual({ type: 'query' });
  });

  it('carries kind only on blocked', () => {
    expect(parseProgramStatusPayload('state=blocked:kind=permission:app=terraform')).toMatchObject({
      state: 'blocked',
      kind: 'permission',
    });
    expect(parseProgramStatusPayload('state=working:kind=auth')).not.toHaveProperty('kind');
    expect(parseProgramStatusPayload('state=blocked:kind=something-else')).not.toHaveProperty('kind');
  });

  it('requires a known state', () => {
    expect(parseProgramStatusPayload('app=brew')).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload('state=busy')).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload('')).toEqual({ type: 'invalid' });
  });

  it('skips a malformed pair and still applies the rest', () => {
    expect(parseProgramStatusPayload('garbage:state=working')).toMatchObject({ state: 'working' });
    expect(parseProgramStatusPayload('state=working:no-equals-sign')).toMatchObject({ state: 'working' });
    // A key outside [a-z]+ makes its pair malformed; the remaining pair still applies.
    expect(parseProgramStatusPayload('State=blocked:app=brew')).toEqual({ type: 'invalid' });
    // A value outside the allowed set makes its pair malformed.
    expect(parseProgramStatusPayload('state=working:app=bad app')).not.toHaveProperty('app');
    expect(parseProgramStatusPayload('state=working:app=bad;app')).not.toHaveProperty('app');
  });

  it('lets the last repeated key win and trims whitespace', () => {
    expect(parseProgramStatusPayload(' state = working : app = codex ')).toMatchObject({
      state: 'working',
      app: 'codex',
    });
    expect(parseProgramStatusPayload('state=working:state=done')).toMatchObject({ state: 'done' });
  });

  it('validates ids and clears the addressed subtree', () => {
    expect(parseProgramStatusPayload('state=done:id=build/test')).toMatchObject({ type: 'report', id: 'build/test' });
    expect(parseProgramStatusPayload('state=clear:id=build/test')).toEqual({ type: 'clear', id: 'build/test' });
    expect(parseProgramStatusPayload('state=clear')).toEqual({ type: 'clear', id: null });
    // Malformed ids ignore the whole report: falling back to root would let a
    // broken id overwrite the root record.
    expect(parseProgramStatusPayload('state=done:id=a//b')).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload(`state=done:id=${'x'.repeat(33)}`)).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload(`state=done:id=${Array(9).fill('a').join('/')}`)).toEqual({ type: 'invalid' });
  });

  it('keeps progress only as an integer percentage on live states', () => {
    expect(parseProgramStatusPayload('state=working:progress=40')).toMatchObject({ progress: 40 });
    expect(parseProgramStatusPayload('state=blocked:kind=permission:progress=100')).toMatchObject({ progress: 100 });
    expect(parseProgramStatusPayload('state=working:progress=101')).not.toHaveProperty('progress');
    expect(parseProgramStatusPayload('state=working:progress=4.5')).not.toHaveProperty('progress');
    expect(parseProgramStatusPayload('state=done:progress=40')).not.toHaveProperty('progress');
  });

  it('drops an out-of-range app instead of the report', () => {
    expect(parseProgramStatusPayload(`state=working:app=${'a'.repeat(33)}`)).not.toHaveProperty('app');
    expect(parseProgramStatusPayload('state=working:app=bad/value')).not.toHaveProperty('app');
  });

  it('decodes title and msg as strict base64 UTF-8', () => {
    expect(parseProgramStatusPayload(`state=done:title=${b64('US East')}:msg=${b64('Pushing image')}`))
      .toMatchObject({ title: 'US East', msg: 'Pushing image' });
    // Padding is optional.
    expect(parseProgramStatusPayload(`state=done:msg=${b64('done').replace(/=+$/, '')}`)).toMatchObject({ msg: 'done' });
    // A report with undecodable base64 is discarded whole.
    expect(parseProgramStatusPayload('state=done:msg=AAAAA')).toEqual({ type: 'invalid' });
    // A value outside the pair charset skips the pair, it does not fail the report.
    expect(parseProgramStatusPayload('state=done:msg=***')).toMatchObject({ type: 'report' });
    // Control characters are refused even though they decode.
    expect(parseProgramStatusPayload(`state=done:msg=${b64('a\u0001b')}`)).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload(`state=done:msg=${b64('a\nb')}`)).toEqual({ type: 'invalid' });
  });

  it('discards reports that break the size limits', () => {
    expect(parseProgramStatusPayload(`state=done:msg=${'A'.repeat(2736)}`)).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload(`state=done:msg=${b64('x'.repeat(2049))}`)).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload(`state=done:title=${b64('x'.repeat(193))}`)).toEqual({ type: 'invalid' });
    expect(parseProgramStatusPayload(`state=working:${'a'.repeat(4096)}`)).toEqual({ type: 'invalid' });
    // A 17-byte key is a limit violation, not a skippable malformed pair.
    expect(parseProgramStatusPayload('state=working:abcdefghijklmnopq=1')).toEqual({ type: 'invalid' });
  });
});

describe('programStatusReply', () => {
  it('answers the probe with every supported state and kind', () => {
    expect(programStatusReply()).toBe(
      '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\',
    );
  });
});

describe('ProgramStatusTracker', () => {
  const apply = (tracker: ProgramStatusTracker, payload: string, now = 1): void => {
    const message = parseProgramStatusPayload(payload);
    tracker.apply(message, now);
  };

  it('carries the shown record msg for notifications', () => {
    const tracker = new ProgramStatusTracker();
    apply(tracker, `state=blocked:kind=question:msg=${b64('Deploy to prod?')}`, 1);
    expect(tracker.snapshot()).toMatchObject({ state: 'blocked', kind: 'question', msg: 'Deploy to prod?' });
    apply(tracker, 'state=working', 2);
    expect(tracker.snapshot()).not.toHaveProperty('msg');
  });

  it('shows the most demanding record', () => {
    const tracker = new ProgramStatusTracker();
    apply(tracker, 'state=working:app=deploy', 1);
    apply(tracker, 'state=working:id=us-east:progress=40', 2);
    apply(tracker, 'state=blocked:kind=permission:id=eu-west', 3);
    expect(tracker.snapshot()).toMatchObject({ state: 'blocked', kind: 'permission', id: 'eu-west' });

    apply(tracker, 'state=clear:id=eu-west', 4);
    expect(tracker.snapshot()).toMatchObject({ state: 'working' });

    apply(tracker, 'state=error', 5);
    expect(tracker.snapshot()).toMatchObject({ state: 'error' });
  });

  it('breaks equal precedence by the most recent report', () => {
    const tracker = new ProgramStatusTracker();
    apply(tracker, 'state=done:id=a', 10);
    apply(tracker, 'state=done:id=b', 20);
    expect(tracker.snapshot()).toMatchObject({ id: 'b', updatedAt: 20 });
    apply(tracker, 'state=done:id=a', 30);
    expect(tracker.snapshot()).toMatchObject({ id: 'a', updatedAt: 30 });
  });

  it('replaces a record whole and inherits app from the nearest ancestor', () => {
    const tracker = new ProgramStatusTracker();
    apply(tracker, 'state=working:app=deploy', 1);
    apply(tracker, 'state=working:id=us-east:progress=40', 2);
    expect(tracker.snapshot()).toMatchObject({ app: 'deploy', progress: 40 });

    // A field missing from the next report is gone from the record.
    apply(tracker, 'state=working:id=us-east', 3);
    expect(tracker.snapshot()).not.toHaveProperty('progress');
  });

  it('drops live records on exit or a new prompt, keeps settled results', () => {
    const tracker = new ProgramStatusTracker();
    apply(tracker, 'state=working', 1);
    apply(tracker, 'state=blocked:kind=auth:id=build', 2);
    tracker.dropLive();
    expect(tracker.snapshot()).toBeNull();

    apply(tracker, 'state=done', 3);
    apply(tracker, 'state=working:id=build', 4);
    tracker.dropLive();
    expect(tracker.snapshot()).toMatchObject({ state: 'done' });

    apply(tracker, 'state=error', 5);
    tracker.dropLive();
    expect(tracker.snapshot()).toMatchObject({ state: 'error' });

    apply(tracker, 'state=idle', 6);
    tracker.dropLive();
    expect(tracker.snapshot()).toMatchObject({ state: 'idle' });
  });

  it('clears the addressed subtree only', () => {
    const tracker = new ProgramStatusTracker();
    apply(tracker, 'state=working:id=build', 1);
    apply(tracker, 'state=working:id=build/compile', 2);
    apply(tracker, 'state=working:id=build/test', 3);
    apply(tracker, 'state=done:id=deploy', 4);
    apply(tracker, 'state=clear:id=build', 5);
    expect(tracker.snapshot()).toMatchObject({ id: 'deploy', state: 'done' });

    apply(tracker, 'state=clear', 6);
    expect(tracker.snapshot()).toBeNull();
  });

  it('caps stored records and evicts the least recently updated', () => {
    const tracker = new ProgramStatusTracker();
    for (let index = 0; index < PROGRAM_STATUS_MAX_RECORDS; index += 1) {
      apply(tracker, `state=idle:id=r${index}`, index);
    }
    apply(tracker, 'state=working:id=fresh', 10_000);
    // root + MAX-records before the new one, so exactly one older record left.
    expect(tracker.recordCount()).toBe(PROGRAM_STATUS_MAX_RECORDS);
    expect(tracker.hasRecord('r0')).toBe(false);
    expect(tracker.hasRecord('r1')).toBe(true);
    expect(tracker.hasRecord('fresh')).toBe(true);
  });

  it('ignores invalid and query messages', () => {
    const tracker = new ProgramStatusTracker();
    apply(tracker, 'state=done', 1);
    apply(tracker, 'state=bogus', 2);
    apply(tracker, '?', 3);
    expect(tracker.snapshot()).toMatchObject({ state: 'done', updatedAt: 1 });
  });
});
