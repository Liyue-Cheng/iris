import type { InstructionDefinition } from 'front-cpu';
import { CHANNELS } from '@shared/protocol';
import { projectScopeRead } from './project-resources';

export const quickAccessISA: Record<string, InstructionDefinition> = {
  'quick-access.add': {
    meta: {
      description: 'Add a file or directory reference to workspace quick-access.txt',
      category: 'task',
      resourceIdentifier: (p: { workspacePath: string }) => [
        projectScopeRead(),
        `quick-access:${p.workspacePath}`,
      ],
      schedulingStrategy: 'serial',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.QUICK_ACCESS_ADD, projectScoped: true },
  },
  'quick-access.remove': {
    meta: {
      description: 'Remove a workspace quick-access.txt reference without deleting its target',
      category: 'task',
      resourceIdentifier: (p: { workspacePath: string }) => [
        projectScopeRead(),
        `quick-access:${p.workspacePath}`,
      ],
      schedulingStrategy: 'serial',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.QUICK_ACCESS_REMOVE, projectScoped: true },
  },
  'quick-access.move': {
    meta: {
      description: 'Reorder one workspace quick-access.txt reference; comments and blank lines stay in place',
      category: 'task',
      resourceIdentifier: (p: { source: { workspacePath: string } }) => [
        projectScopeRead(),
        `quick-access:${p.source.workspacePath}`,
      ],
      schedulingStrategy: 'serial',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.QUICK_ACCESS_MOVE, projectScoped: true },
  },
};
