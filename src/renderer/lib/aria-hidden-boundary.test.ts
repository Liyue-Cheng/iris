// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { hideOthers, inertOthers } from './aria-hidden-boundary';

function buildDom(): void {
  document.body.innerHTML = `
    <div id="root">
      <div id="title-bar">title</div>
      <div id="content">
        <div class="crepe-host" data-editor-isolation="crepe">
          <div class="ProseMirror">
            <h1>heading</h1>
            <div class="milkdown-code-block">
              <div class="cm-editor">
                <div class="cm-announced" aria-live="polite"></div>
              </div>
            </div>
            <p>paragraph</p>
          </div>
        </div>
      </div>
      <div id="toasts"><div class="toast" aria-live="polite">saved</div></div>
    </div>
    <div class="dialog-overlay"></div>
    <div class="dialog-content"><button>ok</button></div>
  `;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('aria-hidden boundary shim', () => {
  it('never marks nodes inside an editing surface', () => {
    buildDom();
    const dialog = document.querySelector<HTMLElement>('.dialog-content')!;
    const undo = hideOthers(dialog);

    // The pane that holds the editor is hidden as a whole…
    const content = document.querySelector<HTMLElement>('#content')!;
    expect(content.getAttribute('aria-hidden')).toBe('true');
    // …and nothing inside the boundary is touched: CodeMirror's live region
    // used to pull the whole editor into aria-hidden's keep path, so
    // ProseMirror saw attribute mutations and rebuilt every node view.
    for (const selector of [
      '.crepe-host',
      '.ProseMirror',
      '.ProseMirror h1',
      '.ProseMirror p',
      '.milkdown-code-block',
      '.cm-editor',
      '.cm-announced',
    ]) {
      const node = document.querySelector<HTMLElement>(selector)!;
      expect(node.hasAttribute('aria-hidden'), selector).toBe(false);
      expect(node.hasAttribute('data-aria-hidden'), selector).toBe(false);
    }

    undo();
    expect(content.hasAttribute('aria-hidden')).toBe(false);
  });

  it('still keeps live regions outside the editor visible to screen readers', () => {
    buildDom();
    const dialog = document.querySelector<HTMLElement>('.dialog-content')!;
    const undo = hideOthers(dialog);

    const toasts = document.querySelector<HTMLElement>('#toasts')!;
    const toast = document.querySelector<HTMLElement>('.toast')!;
    expect(toasts.hasAttribute('aria-hidden')).toBe(false);
    expect(toast.hasAttribute('aria-hidden')).toBe(false);
    // Siblings along the toasts keep-path are hidden, as upstream does.
    expect(document.querySelector('#title-bar')!.getAttribute('aria-hidden')).toBe('true');
    // The dialog itself stays visible.
    expect(dialog.hasAttribute('aria-hidden')).toBe(false);

    undo();
    expect(document.querySelector('#title-bar')!.hasAttribute('aria-hidden')).toBe(false);
  });

  it('keeps its undo scoped so nested dialogs restore the previous state', () => {
    buildDom();
    const dialog = document.querySelector<HTMLElement>('.dialog-content')!;
    const content = document.querySelector<HTMLElement>('#content')!;
    const first = hideOthers(dialog);
    const second = hideOthers(dialog);
    expect(content.getAttribute('aria-hidden')).toBe('true');

    first();
    expect(content.getAttribute('aria-hidden')).toBe('true');
    second();
    expect(content.hasAttribute('aria-hidden')).toBe(false);
  });

  it('marks inert outside the editor without entering it', () => {
    buildDom();
    const dialog = document.querySelector<HTMLElement>('.dialog-content')!;
    const undo = inertOthers(dialog);
    expect(document.querySelector('#content')!.getAttribute('inert')).toBe('true');
    expect(document.querySelector('.ProseMirror p')!.hasAttribute('inert')).toBe(false);
    undo();
    expect(document.querySelector('#content')!.hasAttribute('inert')).toBe(false);
  });
});
