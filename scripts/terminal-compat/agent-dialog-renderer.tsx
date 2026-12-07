// Real React/Radix/xterm UI; only the external IPC boundary is replaced.
import { createRoot, type Root } from 'react-dom/client';
import { AgentTerminalDialog } from '../../src/renderer/components/agent/AgentTerminalDialog';
import { AgentWorkbenchDialog } from '../../src/renderer/components/agent/AgentWorkbenchDialog';
import { TooltipProvider } from '../../src/renderer/components/ui/tooltip';
import { initializeRendererI18n } from '../../src/renderer/i18n';
import { projectScopeState } from '../../src/renderer/stores/project-scope-state';
import { CHANNELS } from '../../src/shared/protocol';
import type { IrisAgentTerminalView } from '../../src/shared/types';

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let style: HTMLStyleElement | undefined;
let originalApi: Window['api'];
let closeCalls = 0;
let replayCalls = 0;
let detachCalls = 0;
let inputs: string[] = [];
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

function search() { return document.querySelector<HTMLElement>('[role="search"]'); }
function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
  if (!found) throw new Error(`Missing dialog button: ${label}`);
  return found;
}

export const agentDialogApi = {
  async agentDialogMount(kind: 'terminal' | 'task' = 'terminal') {
    if (root) throw new Error('Dialog fixture already mounted');
    originalApi = window.api;
    closeCalls = replayCalls = detachCalls = 0;
    inputs = [];
    window.api = {
      windowsBuild: null,
      on: () => () => undefined,
      invoke: async (channel: string, payload?: { data?: string }) => {
        switch (channel) {
          case CHANNELS.IRIS_AGENT_TERMINAL_ATTACH:
          case CHANNELS.IRIS_AGENT_TERMINAL_ACK:
          case CHANNELS.IRIS_AGENT_TERMINAL_RESIZE: return undefined;
          case CHANNELS.IRIS_AGENT_TERMINAL_DETACH: detachCalls++; return undefined;
          case CHANNELS.IRIS_AGENT_TERMINAL_INPUT: inputs.push(payload?.data ?? ''); return undefined;
          case CHANNELS.IRIS_AGENT_TERMINAL_REPLAY:
            replayCalls++;
            return { data: btoa('needle one\r\nneedle two\r\nNEEDLE three\r\n'), seq: -1 };
          default: throw new Error(`Unexpected dialog fixture IPC: ${channel}`);
        }
      },
    } as unknown as Window['api'];
    projectScopeState.set({ root: '/terminal-compat-fixture', generation: 1 });
    await initializeRendererI18n('en-US');
    // The compatibility page has no Tailwind pipeline. Supply geometry only;
    // all event handling, controls and terminal code are production components.
    style = document.createElement('style');
    style.textContent = `.iris-dialog-content{position:fixed;left:40px;top:30px;width:940px;height:600px;display:flex;flex-direction:column;background:#171720;color:white;z-index:100}
      .iris-dialog-content>header{flex:none;height:60px}.iris-dialog-content>div{flex:1;min-height:0}
      .iris-dialog-content .h-full{height:100%}.iris-dialog-content .w-full{width:100%}
      .iris-dialog-content .relative{position:relative}.iris-dialog-content [role=search]{position:absolute;right:20px;top:8px;background:#353540;padding:8px;z-index:101}
      .iris-dialog-content>button{position:absolute;right:8px;top:8px}
      .iris-dialog-content button{min-width:30px;min-height:28px}.iris-dialog-content svg{width:16px;height:16px}
      .iris-dialog-content input{width:220px;height:26px}.iris-dialog-content .sr-only{position:absolute;width:1px;height:1px;overflow:hidden}`;
    document.head.append(style);
    host = document.createElement('div'); document.body.append(host);
    root = createRoot(host);
    const onClose = () => { closeCalls++; root?.render(null); };
    const terminal: IrisAgentTerminalView = { id: 'fixture-terminal', toolActivityId: 'fixture-tool',
      command: 'fixture command', cwd: '/terminal-compat-fixture', revealed: true,
      state: 'running', startedAt: 0, userInput: true };
    root.render(<TooltipProvider>{kind === 'terminal'
      ? <AgentTerminalDialog sessionId="fixture-session" terminal={terminal} onClose={onClose} />
      : <AgentWorkbenchDialog icon={null} title="Fixture task" titleLabel="Fixture task" onClose={onClose}>
        <button type="button">Task control</button>
      </AgentWorkbenchDialog>}
    </TooltipProvider>);
    await frame();
  },
  async agentDialogFocus(target: 'terminal' | 'search' | 'close' | 'task') {
    const element = target === 'terminal' ? document.querySelector<HTMLElement>('.iris-dialog-content .xterm-helper-textarea')
      : target === 'search' ? search()?.querySelector<HTMLInputElement>('input')
        : button(target === 'close' ? 'Close' : 'Task control');
    if (!element) throw new Error(`Missing focus target: ${target}`);
    element.focus(); await frame();
    if (document.activeElement !== element) throw new Error(`Could not focus ${target}`);
  },
  agentDialogPoint(label: string) {
    const element = button(label);
    const rect = element.getBoundingClientRect();
    if (element.disabled || rect.width <= 0 || rect.height <= 0) throw new Error(`Unavailable button: ${label}`);
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  },
  agentDialogState() {
    const bar = search();
    const textarea = document.querySelector('.iris-dialog-content .xterm-helper-textarea');
    const searchInput = bar?.querySelector<HTMLInputElement>('input');
    return { closeCalls, replayCalls, detachCalls, inputs: [...inputs], dialog: !!document.querySelector('[role="dialog"]'),
      terminalReady: !!textarea && textarea.closest('.xterm')?.parentElement?.style.opacity !== '0',
      terminalFocused: !!textarea && document.activeElement === textarea,
      search: !!bar, searchFocused: !!searchInput && document.activeElement === searchInput,
      querySelected: !!searchInput?.value && searchInput.selectionStart === 0 && searchInput.selectionEnd === searchInput.value.length,
      query: searchInput?.value ?? '', counter: bar?.querySelector('span')?.textContent ?? '',
      matchCase: bar ? button('Match case').getAttribute('aria-pressed') === 'true' : false,
      previousDisabled: bar ? button('Previous match').disabled : null,
      nextDisabled: bar ? button('Next match').disabled : null };
  },
  async agentDialogDispose() {
    root?.unmount(); root = undefined;
    await frame();
    host?.remove(); host = undefined; style?.remove(); style = undefined;
    projectScopeState.set(null);
    window.api = originalApi;
  },
};
