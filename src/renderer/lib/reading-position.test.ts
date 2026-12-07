import { describe, expect, it } from 'vitest';
import { readingVersion, resolveReadingPosition, saveReadingPosition, type ReadingModel } from './reading-position';

function model(lines: string[]): ReadingModel {
  let from = 0;
  const blocks = lines.map(text => {
    const block = { text, from, kind: 'line' };
    from += text.length + 1;
    return block;
  });
  return {
    version: () => readingVersion(lines.join('\n')),
    blockAt: pos => blocks.find(b => b.from <= pos && pos <= b.from + b.text.length) ?? null,
    blocks: () => blocks,
  };
}

describe('reading position across edits', () => {
  const passage = '核对清单🙂处理完成后释放锁，再通知下一个等待者。';
  const offset = passage.indexOf('释');
  function save(lines: string[]) {
    return saveReadingPosition({
      model: model(lines), point: { pos: lines.join('\n').indexOf(passage) + offset, y: -5 },
      edge: 'end',
    });
  }
  it('preserves the original offset, viewport offset and edge on the same version', () => {
    expect(resolveReadingPosition(save([passage, passage]), model([passage, passage])))
      .toEqual({ point: { pos: offset, y: -5 }, edge: 'end' });
  });
  it.each([
    ['prepended', ['new', '前言', passage]],
    ['moved', [passage, '前言']],
    ['appended', ['前言', passage, 'new']],
  ] as const)('relocates unique text after it was %s and releases the old end edge', (_, lines) => {
    expect(resolveReadingPosition(save(['前言', passage]), model([...lines])))
      .toEqual({ point: { pos: lines.join('\n').indexOf(passage) + offset, y: -5 }, edge: null });
  });
  it('rejects ambiguity in either version, deletion and rewriting', () => {
    const saved = save([passage]);
    for (const lines of [[passage, passage], [passage + passage], ['different'], [passage.replace('锁', '资源')]]) {
      expect(resolveReadingPosition(saved, model(lines))).toBeNull();
    }
    expect(resolveReadingPosition(save([passage, passage]), model([passage]))).toBeNull();
  });
  it('preserves object geometry only in the identical model', () => {
    const old = model(['[image]']);
    const point = { pos: 0, y: 0, fraction: 0.8 };
    const saved = saveReadingPosition({ model: old, point, edge: null });
    expect(resolveReadingPosition(saved, old)?.point).toEqual(point);
    expect(resolveReadingPosition(saved, model(['insert', '[image]']))).toBeNull();
  });
  it('bounds quotes for long lines and counts Unicode code points for minimum evidence', () => {
    const line = '始'.repeat(10000) + passage + '末'.repeat(10000);
    const saved = save([line]);
    expect(Array.from(saved.quote!.text).length).toBeLessThanOrEqual(64);
    expect(resolveReadingPosition(saved, model(['new', line]))?.point.pos).toBe(10004 + offset);
    expect(saveReadingPosition({ model: model(['🙂🙂🙂🙂']), point: { pos: 4, y: 0 }, edge: null }).quote).toBeNull();
  });
});
