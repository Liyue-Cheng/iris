/**
 * @file doc-isa.ts
 * @purpose `doc.*` instructions — the write path of documents.
 *
 * Document write scheduling:
 * - `doc.save` is SERIAL per `doc:{path}`: rapid saves of one doc queue,
 *   different docs run concurrently.
 * - No optimistic config (local disk has no latency to hide) and no cancel
 *   tags: front-cpu cancellation is cooperative — a "cancelled" write may
 *   still hit the disk, which is dirty semantics. We simply never cancel.
 * - Saves carry the renderer's exact baseline for a main-process
 *   compare-and-swap. `expectedContent: null` is reserved for an explicit
 *   overwrite decision.
 */
import type { InstructionDefinition } from 'front-cpu';
import { CHANNELS } from '@shared/protocol';
import { parseDocPath } from '@shared/layout';
import { projectScopeRead } from './project-resources';

export const docISA: Record<string, InstructionDefinition> = {
  'structure.preview': {
    meta: {
      description: 'Preview structural moves and all affected references',
      category: 'task',
      priority: 5,
      resourceIdentifier: () => [projectScopeRead(), 'filename-maintenance'],
      schedulingStrategy: 'read-write',
      timeout: 120000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.STRUCTURE_PREVIEW, projectScoped: true },
  },
  'filenames.preview': {
    meta: {
      description: 'Preview document filenames and affected references',
      category: 'task',
      priority: 5,
      resourceIdentifier: () => [projectScopeRead(), 'filename-maintenance'],
      schedulingStrategy: 'read-write',
      timeout: 120000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.FILENAMES_PREVIEW, projectScoped: true },
  },
  'filenames.apply': {
    meta: {
      description: 'Apply selected filename proposals and rewrite references',
      category: 'task',
      priority: 5,
      resourceIdentifier: () => [projectScopeRead(), 'filename-maintenance'],
      schedulingStrategy: 'read-write',
      timeout: 120000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.FILENAMES_APPLY, projectScoped: true },
  },
  'doc.save': {
    meta: {
      description: 'Compare-and-swap a document (atomic tmp+rename in main)',
      category: 'task',
      resourceIdentifier: (p: { path: string }) => [projectScopeRead(), `doc:${p.path}`],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.DOC_WRITE, projectScoped: true },
  },

  'doc.delete': {
    meta: {
      description: 'Delete a document (human UI gesture; .iris/ markdown only)',
      category: 'task',
      // Same resource as doc.save: a queued save of this doc must not race
      // the unlink.
      resourceIdentifier: (p: { path: string }) => [projectScopeRead(), `doc:${p.path}`],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.DOC_DELETE, projectScoped: true },
  },

  'doc.create': {
    meta: {
      description: 'Create a typed document (date-prefixed in issue/ and report/)',
      category: 'task',
      // Serialize per target folder so two quick creates probe names in order.
      resourceIdentifier: (p: { workspacePath: string; type: string }) => [
        projectScopeRead(),
        `docdir:${p.workspacePath}/${p.type}`,
      ],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.DOC_CREATE, projectScoped: true },
  },

  'doc.move': {
    meta: {
      description: 'Move a document to a same-type section across workspaces (human gesture)',
      category: 'task',
      // Same resource as doc.save/doc.delete so a queued save of this doc
      // lands before the rename. The type folder resource orders it with
      // creates and section rename/delete/reorder of the same type, so this
      // window's structural edits reach main one at a time. Ordering only:
      // main's structure lock and no-replace move are the actual guarantee.
      resourceIdentifier: (p: { path: string }) => {
        const parsed = parseDocPath(p.path);
        return [
          projectScopeRead(),
          `doc:${p.path}`,
          ...(parsed ? [`docdir:${parsed.workspacePath}/${parsed.type}`] : []),
        ];
      },
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 120000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.DOC_MOVE, projectScoped: true },
  },

  'section.create': {
    meta: {
      description: 'Create an empty section folder below a typed folder (human gesture)',
      category: 'task',
      resourceIdentifier: (p: { workspacePath: string; type: string }) => [
        projectScopeRead(),
        `docdir:${p.workspacePath}/${p.type}`,
      ],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.SECTION_CREATE, projectScoped: true },
  },

  'section.rename': {
    meta: {
      description: 'Rename one section folder in place (human gesture)',
      category: 'task',
      resourceIdentifier: (p: { workspacePath: string; type: string }) => [
        projectScopeRead(),
        `docdir:${p.workspacePath}/${p.type}`,
      ],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 120000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.SECTION_RENAME, projectScoped: true },
  },

  'section.reorder': {
    meta: {
      description: 'Set the order of one folder\'s direct subsections in its order.txt (human gesture)',
      category: 'task',
      resourceIdentifier: (p: { workspacePath: string; type: string }) => [
        projectScopeRead(),
        `docdir:${p.workspacePath}/${p.type}`,
      ],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.SECTION_REORDER, projectScoped: true },
  },

  'section.delete': {
    meta: {
      description: 'Delete one section folder: lift its contents to the parent, or trash everything (human gesture)',
      category: 'task',
      resourceIdentifier: (p: { workspacePath: string; type: string }) => [
        projectScopeRead(),
        `docdir:${p.workspacePath}/${p.type}`,
      ],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 120000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.SECTION_DELETE, projectScoped: true },
  },
};
