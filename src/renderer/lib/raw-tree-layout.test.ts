/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { I18N_RESOURCES } from '@shared/i18n/resources';

const quickAccessSectionSource = readFileSync(
  resolve(__dirname, '../components/lens/QuickAccessSection.tsx'),
  'utf8',
).replace(/\r\n/g, '\n');

describe('RawTree row alignment', () => {
  it('aligns External names with document rows while keeping the folder icon at the row end', () => {
    expect(quickAccessSectionSource).not.toContain("entry.kind === 'directory' ? Folder : File");
    // The fixed w-3 leading slot holds the warning icon or the expand chevron.
    expect(quickAccessSectionSource).toContain(
      '<span className="flex w-3 shrink-0 items-center justify-center text-muted-foreground">',
    );
    expect(quickAccessSectionSource).toContain(
      '<span className="min-w-0 flex-1 truncate">{entry.name}</span>\n      {directory && (\n        expanded\n          ? <FolderOpen',
    );
  });

  it('keeps the QUICK ACCESS heading and accessible name in English in every locale', () => {
    for (const { translation } of Object.values(I18N_RESOURCES)) {
      expect(translation.quickAccess.title).toBe('QUICK ACCESS');
    }
    expect(quickAccessSectionSource).toContain("          {t('quickAccess.title')}");
    expect(quickAccessSectionSource).toContain("aria-label={t('quickAccess.title')}");
  });

  it('relies on automatic projection updates without a manual refresh control', () => {
    // Expanded Quick Access folders are not watched; their manual refresh lives in
    // the context menu only. The External list itself has no refresh button.
    expect(quickAccessSectionSource).not.toContain("aria-label={t('common.refresh')}");
  });
});
