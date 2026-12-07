import { Text } from '@codemirror/state';
import { Schema } from '@milkdown/kit/prose/model';
import { describe, expect, it } from 'vitest';
import { proseReadingModel, sourceReadingModel } from './reading-adapters';

describe('reading adapter coordinates', () => {
  it('preserves UTF-16 positions across blank source lines and emoji', () => {
    const doc = Text.of(['abc😀', '', '目标字符', '']);
    const model = sourceReadingModel(doc);
    const blocks = Array.from(model.blocks());
    expect(blocks.map(({ from, text }) => [from, text])).toEqual([
      [0, 'abc😀'], [6, ''], [7, '目标字符'], [12, ''],
    ]);
    for (const block of blocks) expect(model.blockAt(block.from)).toEqual(block);
    expect(model.blockAt(doc.length + 1)).toBeNull();
  });

  it('maps nested marked text on either side of an atom back to model offsets', () => {
    const schema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        quote: { group: 'block', content: 'block+' },
        paragraph: { group: 'block', content: 'inline*' },
        text: { group: 'inline' },
        image: { inline: true, group: 'inline', atom: true },
      },
      marks: { strong: {} },
    });
    const paragraph = schema.node('paragraph', null, [
      schema.text('甲😀'),
      schema.text('乙', [schema.mark('strong')]),
      schema.node('image'),
      schema.text('目标字符'),
    ]);
    const doc = schema.node('doc', null, [schema.node('quote', null, [paragraph])]);
    const model = proseReadingModel(doc);
    const blocks = Array.from(model.blocks());
    expect(blocks).toEqual([
      { from: 2, text: '甲😀乙', kind: 'paragraph' },
      { from: 7, text: '目标字符', kind: 'paragraph' },
    ]);
    for (const block of blocks) {
      expect(model.blockAt(block.from + 1)).toEqual(block);
      expect(doc.textBetween(block.from, block.from + block.text.length)).toBe(block.text);
    }
    expect(proseReadingModel(schema.nodeFromJSON(doc.toJSON())).version()).toBe(model.version());
    expect(proseReadingModel(schema.node('doc', null, [paragraph])).version()).not.toBe(model.version());
  });
});
