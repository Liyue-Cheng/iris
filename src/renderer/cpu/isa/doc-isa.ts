/**
 * @file doc-isa.ts
 * @purpose `doc.*` instructions — the write path of documents.
 *
 * Iris deviations (technical-design.md):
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
import { projectScopeRead } from './project-resources';

export const docISA: Record<string, InstructionDefinition> = {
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
      description: 'Move a document to another section of its workspace + type (human gesture)',
      category: 'task',
      // Same resource as doc.save/doc.delete so a queued save of this doc
      // lands before the rename; the source folder serializes with creates.
      resourceIdentifier: (p: { path: string }) => [projectScopeRead(), `doc:${p.path}`],
      schedulingStrategy: 'read-write',
      priority: 5,
      timeout: 10000,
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
      timeout: 10000,
    },
    executor: 'ipc',
    config: { channel: CHANNELS.SECTION_RENAME, projectScoped: true },
  },
};
