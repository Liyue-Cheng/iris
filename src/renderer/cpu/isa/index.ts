/**
 * @file isa/index.ts
 * @purpose The complete Iris instruction set. One file per domain
 *   (`{domain}-isa.ts`), merged here. New feature = new instruction —
 *   `grep registerISA`-able, single chokepoint for every side effect.
 */
import type { InstructionDefinition } from 'front-cpu';
import { appISA } from './app-isa';
import { settingsISA } from './settings-isa';
import { projectISA } from './project-isa';
import { docISA } from './doc-isa';
import { sessionISA } from './session-isa';
import { agentISA } from './agent-isa';
import { gitISA } from './git-isa';
import { assetISA } from './asset-isa';
import { quickAccessISA } from './quick-access-isa';

export const ISA: Record<string, InstructionDefinition> = {
  ...appISA,
  ...settingsISA,
  ...projectISA,
  ...docISA,
  ...sessionISA,
  ...agentISA,
  ...gitISA,
  ...assetISA,
  ...quickAccessISA,
};
