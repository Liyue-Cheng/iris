import { beforeEach, describe, expect, it } from 'vitest';
import { documentNavigationStore } from '@renderer/stores/document-navigation-store';

describe('document navigation targets', () => {
  beforeEach(() => documentNavigationStore.clear());

  it('binds a target to document path and editor generation', () => {
    const id = documentNavigationStore.begin('.iris/issue/a.md', 'details');
    expect(documentNavigationStore.getPending('.iris/issue/a.md')).toBe(true);
    expect(documentNavigationStore.activate(id, 3)).toBe(true);
    expect(documentNavigationStore.get()).toMatchObject({ path: '.iris/issue/a.md', generation: 3, fragment: 'details' });
  });

  it('does not let an older consumer clear a newer request', () => {
    const first = documentNavigationStore.begin('.iris/issue/a.md', 'old');
    documentNavigationStore.activate(first, 1);
    const stale = documentNavigationStore.get()!;
    const second = documentNavigationStore.begin('.iris/report/b.md', 'new');
    expect(documentNavigationStore.activate(first, 1)).toBe(false);
    documentNavigationStore.activate(second, 2);
    const latest = documentNavigationStore.get()!;

    expect(documentNavigationStore.consume(stale)).toBe(false);
    expect(documentNavigationStore.get()).toEqual(latest);
    expect(documentNavigationStore.consume(latest)).toBe(true);
    expect(documentNavigationStore.get()).toBeNull();
  });
});
