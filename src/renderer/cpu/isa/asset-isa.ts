/** Managed companion-asset write instructions. Queries use asset:list directly. */
import type { InstructionDefinition } from 'front-cpu';
import { CHANNELS } from '@shared/protocol';
import { projectScopeRead } from './project-resources';

export const assetISA: Record<string, InstructionDefinition> = {
  'asset.import': {
    meta: {
      description: 'Import bytes into a document companion asset directory',
      category: 'task',
      resourceIdentifier: (p: { docPath: string }) => [
        projectScopeRead(),
        `doc:${p.docPath}`,
        `assets:${p.docPath}`,
      ],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 15000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.ASSET_IMPORT, projectScoped: true },
  },

  'asset.create-folder': {
    meta: {
      description: 'Create or import a managed resource folder',
      category: 'task',
      resourceIdentifier: (p: { docPath: string }) => [projectScopeRead(), `doc:${p.docPath}`, `assets:${p.docPath}`],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 300000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.ASSET_CREATE_FOLDER, projectScoped: true },
  },

  'artifact.edit': {
    meta: {
      description: 'Apply or undo a single artifact list edit',
      category: 'task',
      resourceIdentifier: (p: { docPath: string }) => [projectScopeRead(), `doc:${p.docPath}`, `assets:${p.docPath}`],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 30000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.ARTIFACT_EDIT, projectScoped: true },
  },

  'artifact.add': {
    meta: {
      description: 'Register a file or directory as a document artifact',
      category: 'task',
      resourceIdentifier: (p: { docPath: string }) => [projectScopeRead(), `doc:${p.docPath}`, `assets:${p.docPath}`],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.ARTIFACT_ADD, projectScoped: true },
  },

  'artifact.remove': {
    meta: {
      description: 'Remove an artifact registration',
      category: 'task',
      resourceIdentifier: (p: { docPath: string }) => [projectScopeRead(), `doc:${p.docPath}`, `assets:${p.docPath}`],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.ARTIFACT_REMOVE, projectScoped: true },
  },
};
