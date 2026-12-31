import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  truncate,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { writeFileAtomic } from '../atomic-write';
import type { AgentHistorySnapshot, AgentContentPart } from '@shared/agent-protocol';
import type {
  IrisAgentAnchor,
  IrisAgentAttachment,
  IrisAgentImageMimeType,
  IrisAgentProviderContextBundle,
  IrisAgentProviderContextCall,
  IrisAgentRuntimeState,
  ProjectScope,
} from '@shared/types';
import { IRIS_AGENT_IMAGE_MIME_TYPES } from '@shared/types';
import { imageExtensionFor } from '@shared/image-signature';
import type { AgentSessionAggregate } from './session-model';
import {
  cloneAgentSession,
  isAgentSessionClosed,
  isAgentSessionQuiescent,
  normalizeAgentSessionAggregate,
} from './session-model';
import {
  applyAgentDomainTransaction,
  createAgentDomainTransaction,
  isAgentDomainTransaction,
  type AgentDomainTransaction,
} from './session-events';
import { isDeepStrictEqual } from 'node:util';
import {
  renderProviderContextCall,
  renderProviderContextIndex,
  sanitizeProviderContextCall,
} from './context-artifact';
import { buildAgentContextFromSession } from './trace-context';

export const IRIS_AGENT_SESSION_STORE_VERSION = 3 as const;
// Version of the store root layout. A root written by a newer application is
// refused instead of being read with an older model.
const STORE_MANIFEST_VERSION = 2 as const;

interface ProjectIndex {
  version: typeof IRIS_AGENT_SESSION_STORE_VERSION;
  projectRoot: string;
  sessionIds: string[];
}

/**
 * Metadata for a closed Session that was NOT loaded into memory. Reading the
 * snapshot alone is what keeps startup independent of how much history a
 * project accumulated: the journal is only replayed when the Session is
 * actually reopened (see `ensureLoaded`).
 */
export interface ArchivedAgentSessionMeta {
  id: string;
  anchor: IrisAgentAnchor;
  displayName: string;
  state: IrisAgentRuntimeState;
  createdAt: number;
  updatedAt: number;
  revision: number;
  journalHash: string;
  closed: boolean;
  intentCount: number;
  lastUserMessage: string;
  parentSessionId?: string;
}

interface SessionSnapshot {
  version: typeof IRIS_AGENT_SESSION_STORE_VERSION;
  revision: number;
  journalHash: string;
  session: AgentSessionAggregate;
}

interface JournalRecord {
  version: typeof IRIS_AGENT_SESSION_STORE_VERSION;
  revision: number;
  previousHash: string;
  journalHash: string;
  committedAt: number;
  transaction: AgentDomainTransaction;
}

export function agentV3Root(userDataPath: string): string {
  return join(resolve(userDataPath), 'iris-agent-v3');
}

export function agentSessionStorePath(userDataPath: string, projectRoot: string): string {
  return join(agentV3Root(userDataPath), 'projects', projectKey(projectRoot), 'index.json');
}

async function ensureStoreManifest(userDataPath: string): Promise<void> {
  const v3Root = agentV3Root(userDataPath);
  const manifest = join(v3Root, 'manifest.json');
  try {
    const parsed: unknown = JSON.parse(await readFile(manifest, 'utf8'));
    if (isRecord(parsed) && typeof parsed.version === 'number' && parsed.version > STORE_MANIFEST_VERSION) {
      throw new Error(`Iris Agent session store version ${String(parsed.version)} is newer than this application.`);
    }
    return;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  await mkdir(v3Root, { recursive: true });
  await writeFileAtomic(manifest, JSON.stringify({
    version: STORE_MANIFEST_VERSION,
    createdAt: Date.now(),
  }, null, 2) + '\n');
}

export class IrisAgentSessionStore {
  private readonly sessions = new Map<string, AgentSessionAggregate>();
  private readonly journalHashes = new Map<string, string>();
  /** Closed Sessions kept on disk but deliberately not loaded into memory. */
  private readonly archived = new Map<string, ArchivedAgentSessionMeta>();
  private index: ProjectIndex;

  private constructor(
    private readonly projectRoot: string,
    private readonly projectDir: string,
    index: ProjectIndex,
  ) {
    this.index = index;
  }

  static async load(options: {
    userDataPath: string;
    projectRoot: string;
    debounceMs?: number;
  }): Promise<IrisAgentSessionStore> {
    void options.debounceMs;
    await ensureStoreManifest(options.userDataPath);
    const projectDir = dirname(agentSessionStorePath(options.userDataPath, options.projectRoot));
    await mkdir(join(projectDir, 'sessions'), { recursive: true });
    const index = await readProjectIndex(join(projectDir, 'index.json'), options.projectRoot);
    const store = new IrisAgentSessionStore(
      options.projectRoot,
      projectDir,
      index,
    );
    const ids = new Set(index.sessionIds);
    for (const directory of await readdir(join(projectDir, 'sessions'), { withFileTypes: true })) {
      if (!directory.isDirectory()) continue;
      const sessionDir = join(projectDir, 'sessions', directory.name);
      const snapshot = await readSnapshot(join(sessionDir, 'snapshot.json'));
      const discoveredId = snapshot?.session.id ?? await discoverSessionId(join(sessionDir, 'journal.ndjson'));
      if (discoveredId && (!snapshot || snapshot.session.projectRoot === options.projectRoot)) ids.add(discoveredId);
    }
    for (const id of ids) {
      // A closed Session loads from its snapshot alone. The snapshot is written
      // at the moment it was archived, so the journal has nothing newer to add;
      // replaying it would only cost the hash-chain validation of the whole
      // history. `ensureLoaded` performs that validation if it is reopened.
      const archived = await store.readArchivedMeta(id);
      if (archived) {
        store.archived.set(id, archived);
        continue;
      }
      const loaded = await store.loadSession(id);
      if (!loaded) continue;
      store.sessions.set(id, loaded.session);
      store.journalHashes.set(id, loaded.journalHash);
    }
    store.index = {
      version: IRIS_AGENT_SESSION_STORE_VERSION,
      projectRoot: options.projectRoot,
      sessionIds: [...new Set([...store.sessions.keys(), ...store.archived.keys()])],
    };
    await store.writeIndex();
    for (const session of [...store.sessions.values()]) {
      if (isInterrupted(session)) {
        await store.commit(await recoverInterrupted(session));
      }
    }
    return store;
  }

  list(_scope?: ProjectScope): AgentSessionAggregate[] {
    // Closed Sessions are history, not live instances. They stay on disk and
    // remain reachable through `historyEntries`, but they never project into
    // the right pane or the activity dots again until reopened.
    return [...this.sessions.values()]
      .filter((session) => !isAgentSessionClosed(session))
      .map(cloneAgentSession);
  }

  get(sessionId: string): AgentSessionAggregate | null {
    const session = this.sessions.get(sessionId);
    return session ? cloneAgentSession(session) : null;
  }

  /**
   * Loads one closed Session on demand, validating its journal exactly like a
   * normal load. Reopening is the only moment an archived Session's full
   * journal is read, which is what keeps the startup path cheap.
   */
  async ensureLoaded(sessionId: string): Promise<AgentSessionAggregate | null> {
    const existing = this.sessions.get(sessionId);
    if (existing) return cloneAgentSession(existing);
    if (!this.archived.has(sessionId)) return null;
    const loaded = await this.loadSession(sessionId);
    if (!loaded) return null;
    this.sessions.set(sessionId, loaded.session);
    this.journalHashes.set(sessionId, loaded.journalHash);
    this.archived.delete(sessionId);
    return cloneAgentSession(loaded.session);
  }

  /**
   * Every Session of one anchor — live and closed alike — as metadata only.
   * Loaded Sessions are read from memory (freshest), the rest from their
   * snapshots. This is the read model behind the document's history list.
   */
  historyEntries(anchor: IrisAgentAnchor): ArchivedAgentSessionMeta[] {
    const byId = new Map<string, ArchivedAgentSessionMeta>();
    for (const [id, meta] of this.archived) {
      if (sameAnchor(meta.anchor, anchor)) byId.set(id, { ...meta });
    }
    for (const session of this.sessions.values()) {
      if (!sameAnchor(session.anchor, anchor)) continue;
      const meta = metaOfAggregate(session, this.journalHashes.get(session.id) ?? '');
      if (meta.intentCount === 0) {
        byId.delete(session.id);
        continue;
      }
      byId.set(session.id, meta);
    }
    return [...byId.values()]
      .filter((meta) => meta.intentCount > 0)
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }

  async commit(source: AgentSessionAggregate): Promise<AgentSessionAggregate> {
    if (source.projectRoot !== this.projectRoot) {
      throw new Error('Iris Agent session is outside this store project.');
    }
    const previous = this.sessions.get(source.id);
    const now = Date.now();
    const session = cloneAgentSession(source);
    session.revision = previous ? previous.revision + 1 : Math.max(1, session.revision);
    session.updatedAt = Math.max(now, (previous?.updatedAt ?? 0) + 1);
    const transaction = createAgentDomainTransaction(previous ?? null, session);
    const replayed = applyAgentDomainTransaction(previous ?? null, transaction);
    if (!isDeepStrictEqual(replayed, session)) {
      throw new Error('Iris Agent domain transaction did not reproduce the committed aggregate.');
    }
    const previousHash = this.journalHashes.get(session.id) ?? '';
    const committedAt = now;
    const hash = journalHash({
      version: IRIS_AGENT_SESSION_STORE_VERSION,
      revision: session.revision,
      previousHash,
      committedAt,
      transaction,
    });
    const record: JournalRecord = {
      version: IRIS_AGENT_SESSION_STORE_VERSION,
      revision: session.revision,
      previousHash,
      journalHash: hash,
      committedAt,
      transaction,
    };
    const directory = this.sessionDir(session.id);
    await mkdir(directory, { recursive: true });
    const journal = await open(join(directory, 'journal.ndjson'), 'a');
    try {
      await journal.writeFile(JSON.stringify(record) + '\n', 'utf8');
      await journal.sync();
    } finally {
      await journal.close();
    }
    const isNew = !previous;
    this.sessions.set(session.id, session);
    this.journalHashes.set(session.id, hash);
    if (isNew) {
      this.index = { ...this.index, sessionIds: [...this.index.sessionIds, session.id] };
    }
    if (isAgentSessionQuiescent(session)) {
      await writeFileAtomic(join(directory, 'snapshot.json'), JSON.stringify({
        version: IRIS_AGENT_SESSION_STORE_VERSION,
        revision: session.revision,
        journalHash: hash,
        session,
      } satisfies SessionSnapshot, null, 2) + '\n').catch(() => undefined);
    }
    if (isNew) await this.writeIndex().catch(() => undefined);
    return cloneAgentSession(session);
  }

  async commitBranch(
    sourceSessionId: string,
    branch: AgentSessionAggregate,
  ): Promise<AgentSessionAggregate> {
    const source = this.sessions.get(sourceSessionId);
    if (!source) throw new Error('[IrisAgentSessionStore] unknown source session ' + sourceSessionId);
    if (branch.id === source.id || branch.parentSessionId !== source.id) {
      throw new Error('Iris Agent branch does not identify its source session.');
    }
    if (this.sessions.has(branch.id)) {
      throw new Error('Iris Agent branch session already exists.');
    }
    const directory = this.sessionDir(branch.id);
    const exists = await lstat(directory).then(() => true, (error: unknown) => {
      if (isMissing(error)) return false;
      throw error;
    });
    if (exists) throw new Error('Iris Agent branch storage already exists.');

    try {
      await this.copyBranchArtifacts(source, branch);
      return await this.commit(branch);
    } catch (error) {
      if (!this.sessions.has(branch.id)) {
        assertInside(join(this.projectDir, 'sessions'), directory);
        await rm(directory, { recursive: true, force: true });
      }
      throw error;
    }
  }

  async delete(sessionId: string): Promise<void> {
    const directory = this.sessionDir(sessionId);
    assertInside(this.projectDir, directory);
    await rm(directory, { recursive: true, force: true });
    this.sessions.delete(sessionId);
    this.archived.delete(sessionId);
    this.journalHashes.delete(sessionId);
    this.index = {
      ...this.index,
      sessionIds: this.index.sessionIds.filter((candidate) => candidate !== sessionId),
    };
    await this.writeIndex();
  }

  async savePromptSnapshot(sessionId: string, intentId: string, prompt: string): Promise<void> {
    await writeFileAtomic(this.promptSnapshotPath(sessionId, intentId), prompt);
  }

  promptSnapshotPath(sessionId: string, intentId: string): string {
    return join(this.intentArtifactDir(sessionId, intentId), 'assembled-input.txt');
  }

  artifactRoot(sessionId: string): string {
    return join(this.sessionDir(sessionId), 'artifacts');
  }

  async appendProviderContext(
    sessionId: string,
    intentId: string,
    call: IrisAgentProviderContextCall,
    assembledInputAvailable = true,
    runtimeIdentity?: NonNullable<IrisAgentProviderContextBundle['runtimeIdentity']>,
  ): Promise<IrisAgentProviderContextBundle> {
    const existing = await this.readProviderContextBundle(sessionId, intentId);
    const sanitized = sanitizeProviderContextCall(call);
    const calls = existing?.calls ?? [];
    const duplicate = calls.find((candidate) => candidate.index === sanitized.index);
    if (duplicate) return existing!;
    const callBase = `call-${String(calls.length).padStart(3, '0')}`;
    const jsonFile = callBase + '.json';
    const textFile = callBase + '.txt';
    const callJson = JSON.stringify(sanitized, null, 2) + '\n';
    const bundle: IrisAgentProviderContextBundle = {
      schemaVersion: 3,
      kind: 'provider-context-bundle',
      sessionId,
      intentId,
      createdAt: existing?.createdAt ?? sanitized.capturedAt,
      assembledInput: { available: assembledInputAvailable },
      contextStage: 'provider-payload',
      compaction: 'disabled',
      ...(runtimeIdentity ?? existing?.runtimeIdentity
        ? { runtimeIdentity: runtimeIdentity ?? existing!.runtimeIdentity }
        : {}),
      calls: [...calls, {
        index: sanitized.index,
        capturedAt: sanitized.capturedAt,
        provider: sanitized.provider,
        model: sanitized.model,
        api: sanitized.api,
        jsonFile,
        textFile,
        sha256: sha256(callJson),
      }],
    };
    const contextDir = this.providerContextDir(sessionId, intentId);
    await writeFileAtomic(join(contextDir, jsonFile), callJson);
    await writeFileAtomic(join(contextDir, textFile), renderProviderContextCall(sanitized));
    await writeFileAtomic(this.providerContextJsonPath(sessionId, intentId), JSON.stringify(bundle, null, 2) + '\n');
    await this.refreshProviderContextText(sessionId, intentId).catch(() => undefined);
    return bundle;
  }

  providerContextTextPath(sessionId: string, intentId: string): string {
    return join(this.providerContextDir(sessionId, intentId), 'index.txt');
  }

  async refreshProviderContextText(sessionId: string, intentId: string): Promise<void> {
    const bundle = await this.readProviderContextBundle(sessionId, intentId);
    if (!bundle) throw new Error('Provider context bundle is unavailable.');
    const calls = await this.loadIndexedInvokes(sessionId, intentId, bundle.calls);
    const attempts = this.sessions.get(sessionId)?.invokeAttempts.filter(
      (attempt) => attempt.intentId === intentId,
    ) ?? [];
    await writeFileAtomic(
      this.providerContextTextPath(sessionId, intentId),
      renderProviderContextIndex(bundle, calls, attempts),
    );
  }

  history(sessionId: string): Promise<AgentHistorySnapshot> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('[IrisAgentSessionStore] unknown session ' + sessionId);
    return this.hydrateHistory(sessionId, buildAgentContextFromSession(session));
  }

  /**
   * Stores one immutable image and returns its content-addressed identity. The
   * path is derived from the hash and the MIME type alone, never from the
   * supplied name, so a hostile file name cannot reach outside the directory.
   * Identical bytes are one file, which is what makes repeated reads of the
   * same screenshot free.
   */
  async saveAttachment(
    sessionId: string,
    input: {
      name: string;
      mimeType: IrisAgentImageMimeType;
      bytes: Buffer;
      width?: number;
      height?: number;
    },
  ): Promise<IrisAgentAttachment> {
    if (!this.sessions.has(sessionId)) {
      throw new Error('[IrisAgentSessionStore] unknown session ' + sessionId);
    }
    if (!IRIS_AGENT_IMAGE_MIME_TYPES.includes(input.mimeType)) {
      throw new Error('Iris Agent attachment MIME type is unsupported: ' + input.mimeType);
    }
    if (input.bytes.byteLength === 0) throw new Error('Iris Agent attachment is empty.');
    const id = createHash('sha256').update(input.bytes).digest('hex');
    const attachment: IrisAgentAttachment = {
      id,
      // Display metadata only; it is never part of a path.
      name: input.name.slice(0, 200),
      mimeType: input.mimeType,
      bytes: input.bytes.byteLength,
      ...(input.width === undefined ? {} : { width: input.width }),
      ...(input.height === undefined ? {} : { height: input.height }),
    };
    const path = this.attachmentPath(sessionId, attachment);
    const exists = await lstat(path).then(() => true, (error: unknown) => {
      if (isMissing(error)) return false;
      throw error;
    });
    if (!exists) {
      await mkdir(dirname(path), { recursive: true });
      await writeFileAtomic(path, input.bytes);
    }
    return attachment;
  }

  async readAttachment(sessionId: string, attachment: IrisAgentAttachment): Promise<Buffer> {
    return this.readAttachmentById(sessionId, attachment.id, attachment.mimeType);
  }

  /**
   * Removes files created for a failed send, but only when the current Session
   * has not committed a reference to them. Content-addressed files may already
   * belong to an older Intent, so cleanup must never be an unconditional rm.
   */
  async removeAttachmentsIfUnreferenced(
    sessionId: string,
    attachments: readonly IrisAgentAttachment[],
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('[IrisAgentSessionStore] unknown session ' + sessionId);
    const referenced = referencedAttachmentKeys(session);
    const removed = new Set<string>();
    for (const attachment of attachments) {
      const key = attachmentKey(attachment);
      if (referenced.has(key) || removed.has(key)) continue;
      removed.add(key);
      await rm(this.attachmentPath(sessionId, attachment), { force: true });
    }
  }

  /**
   * Reads raw attachment bytes from identity plus MIME type alone. Both are
   * validated, so a caller that only holds a persisted reference — a tool
   * operation result, for instance — cannot name a file outside the store.
   */
  async readAttachmentById(
    sessionId: string,
    attachmentId: string,
    mimeType: IrisAgentImageMimeType,
  ): Promise<Buffer> {
    if (!this.sessions.has(sessionId)) {
      throw new Error('[IrisAgentSessionStore] unknown session ' + sessionId);
    }
    return readFile(this.attachmentPath(sessionId, { id: attachmentId, mimeType }));
  }

  /**
   * The provider-facing projection. Attachment bytes are loaded here rather
   * than stored on the aggregate, so the journal stays small while a resumed
   * Session still reconstructs exactly the images it originally sent — even if
   * the file the Agent read has since changed on disk.
   */
  private async hydrateHistory(
    sessionId: string,
    snapshot: AgentHistorySnapshot,
  ): Promise<AgentHistorySnapshot> {
    const loaded = new Map<string, string>();
    const messages = await Promise.all(snapshot.messages.map(async (message) => {
      if (!message.attachments?.length) return message;
      const parts: AgentContentPart[] = [];
      let addedImage = false;
      if (typeof message.content === 'string') {
        if (message.content) parts.push({ type: 'text', text: message.content });
      } else {
        parts.push(...structuredClone(message.content));
      }
      for (const attachment of message.attachments) {
        let dataBase64 = loaded.get(attachment.id);
        if (dataBase64 === undefined) {
          dataBase64 = await this.readAttachment(sessionId, attachment)
            .then((bytes) => bytes.toString('base64'))
            .catch(() => '');
          loaded.set(attachment.id, dataBase64);
        }
        // A missing file must never become a fabricated image: the message
        // keeps its text so the model still sees that something was there.
        if (!dataBase64) continue;
        parts.push({ type: 'image', attachment: { ...attachment }, dataBase64 });
        addedImage = true;
      }
      // A message with no readable image keeps its original shape, so history
      // for every text-only turn is exactly what it always was.
      return addedImage ? { ...message, content: parts } : message;
    }));
    return { ...snapshot, messages };
  }

  private attachmentPath(
    sessionId: string,
    attachment: { id: string; mimeType: IrisAgentImageMimeType },
  ): string {
    // `id` is the sha256 of the bytes, so the file name is content-addressed.
    // Rejecting anything else keeps a forged descriptor from selecting an
    // arbitrary file inside the attachment directory.
    if (!/^[0-9a-f]{64}$/u.test(attachment.id)) {
      throw new Error('Iris Agent attachment identity is invalid.');
    }
    if (!IRIS_AGENT_IMAGE_MIME_TYPES.includes(attachment.mimeType)) {
      throw new Error('Iris Agent attachment MIME type is unsupported: ' + attachment.mimeType);
    }
    return join(
      this.attachmentsDir(sessionId),
      attachment.id + imageExtensionFor(attachment.mimeType),
    );
  }

  private attachmentsDir(sessionId: string): string {
    return join(this.artifactRoot(sessionId), 'attachments');
  }

  async flush(): Promise<void> {}

  destroy(): void {}

  get root(): string {
    return this.projectRoot;
  }

  private async loadSession(sessionId: string): Promise<SessionSnapshot | null> {
    const directory = this.sessionDir(sessionId);
    const journalPath = join(directory, 'journal.ndjson');
    try {
      const rawJournal = await readFile(journalPath, 'utf8');
      const lines = rawJournal.split(/\r?\n/u).filter(Boolean);
      let previousHash = '';
      const records: JournalRecord[] = [];
      let partialTail = false;
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]!;
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch (error) {
          if (index === lines.length - 1 && !rawJournal.endsWith('\n')) {
            partialTail = true;
            break;
          }
          throw new Error('Iris Agent journal contains a malformed record before its tail.', { cause: error });
        }
        if (!isJournalRecord(value)) {
          throw new Error('Iris Agent journal contains an invalid record.');
        }
        if (value.previousHash !== previousHash) {
          throw new Error('Iris Agent journal hash chain is broken.');
        }
        if (value.revision !== records.length + 1) {
          throw new Error('Iris Agent journal revision sequence is broken.');
        }
        const expected = journalHash({
          version: value.version,
          revision: value.revision,
          previousHash: value.previousHash,
          committedAt: value.committedAt,
          transaction: value.transaction,
        });
        if (expected !== value.journalHash) {
          throw new Error('Iris Agent journal record hash is invalid.');
        }
        records.push(value);
        previousHash = value.journalHash;
      }
      if (partialTail) {
        const validPrefix = rawJournal.slice(0, rawJournal.lastIndexOf('\n') + 1);
        await truncate(journalPath, Buffer.byteLength(validPrefix, 'utf8'));
      }
      if (records.length > 0) {
        const snapshot = await readSnapshot(join(directory, 'snapshot.json'));
        let session: AgentSessionAggregate | null = null;
        let replayFrom = 0;
        if (snapshot) {
          const anchor = records[snapshot.revision - 1];
          if (!anchor || anchor.journalHash !== snapshot.journalHash) {
            throw new Error('Iris Agent snapshot is not anchored in its journal.');
          }
          session = normalizeAgentSessionAggregate(cloneAgentSession(snapshot.session));
          replayFrom = snapshot.revision;
        }
        for (const record of records.slice(replayFrom)) {
          session = applyAgentDomainTransaction(session, record.transaction);
          if (session.revision !== record.revision) {
            throw new Error('Iris Agent journal transaction produced the wrong revision.');
          }
        }
        const latest = records[records.length - 1]!;
        if (session?.id !== sessionId || session.projectRoot !== this.projectRoot) return null;
        const loaded = {
          version: IRIS_AGENT_SESSION_STORE_VERSION,
          revision: latest.revision,
          journalHash: latest.journalHash,
          session: cloneAgentSession(session),
        } satisfies SessionSnapshot;
        return loaded;
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const snapshot = await readSnapshot(join(directory, 'snapshot.json'));
    return snapshot?.session.id === sessionId && snapshot.session.projectRoot === this.projectRoot
      ? snapshot
      : null;
  }

  private sessionDir(sessionId: string): string {
    return join(this.projectDir, 'sessions', sha256(sessionId).slice(0, 32));
  }

  /**
   * Reads only the snapshot of a closed Session. Returns null for anything that
   * is not a closed, quiescent Session of this project, which sends the caller
   * down the full journal-replay path instead.
   */
  private async readArchivedMeta(sessionId: string): Promise<ArchivedAgentSessionMeta | null> {
    const directory = this.sessionDir(sessionId);
    const snapshot = await readSnapshot(join(directory, 'snapshot.json'));
    const session = snapshot?.session;
    if (!snapshot || !session || session.id !== sessionId) return null;
    if (session.projectRoot !== this.projectRoot) return null;
    if (!isAgentSessionClosed(session) || !isAgentSessionQuiescent(session)) return null;
    // A snapshot is a cache, not the journal authority. A crash or failed
    // atomic write can leave an older closed snapshot beside a newer valid
    // reopen record. Reading only the last complete journal record keeps this
    // check independent of history length while preventing that stale snapshot
    // from hiding a live Session.
    const tail = await readLastCompleteJournalRecord(join(directory, 'journal.ndjson'));
    if (tail && (tail.revision !== snapshot.revision || tail.journalHash !== snapshot.journalHash)) {
      return null;
    }
    return { ...metaOfAggregate(session, snapshot.journalHash), revision: snapshot.revision };
  }

  private intentArtifactDir(sessionId: string, intentId: string): string {
    return join(this.sessionDir(sessionId), 'artifacts', 'intents', sha256(intentId).slice(0, 32));
  }

  private providerContextDir(sessionId: string, intentId: string): string {
    return join(this.intentArtifactDir(sessionId, intentId), 'provider-context');
  }

  private async copyBranchArtifacts(
    source: AgentSessionAggregate,
    branch: AgentSessionAggregate,
  ): Promise<void> {
    // Attachments belong to the Session, not to one Intent: a branch re-sends
    // the same images, so it needs its own copy of the bytes they reference.
    await copyImmutableArtifactTreeIfPresent(
      this.attachmentsDir(source.id),
      this.attachmentsDir(branch.id),
    );
    const sourceIntentIds = new Set(source.intents.map((intent) => intent.id));
    for (const intent of branch.intents) {
      if (!sourceIntentIds.has(intent.id)) {
        throw new Error('Iris Agent branch contains an Intent outside its source session.');
      }
      if (!intent.assembledInputAvailable) continue;
      await assertImmutableArtifactPath(
        this.artifactRoot(source.id),
        this.intentArtifactDir(source.id, intent.id),
      );
      await copyImmutableArtifactTree(
        this.intentArtifactDir(source.id, intent.id),
        this.intentArtifactDir(branch.id, intent.id),
      );
      await this.rewriteBranchedProviderContext(source.id, branch, intent.id);
    }

  }

  private async rewriteBranchedProviderContext(
    sourceSessionId: string,
    branch: AgentSessionAggregate,
    intentId: string,
  ): Promise<void> {
    const path = this.providerContextJsonPath(branch.id, intentId);
    let value: unknown;
    try {
      value = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    const sourceBundle = isProviderContextBundle(value) ? value : null;
    if (!sourceBundle || sourceBundle.sessionId !== sourceSessionId || sourceBundle.intentId !== intentId) {
      throw new Error('Iris Agent branch provider context has invalid ownership.');
    }
    const bundle: IrisAgentProviderContextBundle = {
      ...structuredClone(sourceBundle),
      schemaVersion: 3,
      sessionId: branch.id,
      intentId,
    };
    await writeFileAtomic(path, JSON.stringify(bundle, null, 2) + '\n');
    const calls = await this.loadIndexedInvokes(branch.id, intentId, bundle.calls);
    const attempts = branch.invokeAttempts.filter((attempt) => attempt.intentId === intentId);
    await writeFileAtomic(
      this.providerContextTextPath(branch.id, intentId),
      renderProviderContextIndex(bundle, calls, attempts),
    );
  }

  private providerContextJsonPath(sessionId: string, intentId: string): string {
    return join(this.providerContextDir(sessionId, intentId), 'index.json');
  }

  private async readProviderContextBundle(
    sessionId: string,
    intentId: string,
  ): Promise<IrisAgentProviderContextBundle | null> {
    try {
      const path = this.providerContextJsonPath(sessionId, intentId);
      const value: unknown = JSON.parse(await readFile(path, 'utf8'));
      return isProviderContextBundle(value) ? value : null;
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  private async loadIndexedInvokes(
    sessionId: string,
    intentId: string,
    calls: IrisAgentProviderContextBundle['calls'],
  ): Promise<IrisAgentProviderContextCall[]> {
    return Promise.all(calls.map(async (indexed) => {
      const raw = await readFile(join(this.providerContextDir(sessionId, intentId), indexed.jsonFile), 'utf8');
      if (sha256(raw) !== indexed.sha256) throw new Error('Stored provider context call hash mismatch.');
      const value: unknown = JSON.parse(raw);
      if (!isProviderContextCall(value)) throw new Error('Stored provider context call is invalid.');
      return value;
    }));
  }

  private async writeIndex(): Promise<void> {
    await writeFileAtomic(join(this.projectDir, 'index.json'), JSON.stringify(this.index, null, 2) + '\n');
  }
}

async function recoverInterrupted(
  source: AgentSessionAggregate,
): Promise<AgentSessionAggregate> {
  const session = cloneAgentSession(source);
  const intent = session.intents.find((candidate) => candidate.id === session.currentIntentId);
  const now = Date.now();
  if (intent) {
    const message = 'Iris restarted before the Agent intent settled.';
    intent.state = 'paused';
    intent.pauseReason = 'restart';
    intent.pauseMessage = message;
    for (const activity of session.timeline) {
      if (activity.kind === 'reply' && activity.intentId === intent.id && activity.state === 'streaming') {
        activity.state = 'stopped';
        activity.contextDisposition = 'excluded';
        activity.completedAt = now;
      }
      if (activity.kind === 'tool' && activity.intentId === intent.id && activity.state === 'running') {
        activity.state = 'canceled';
        activity.completedAt = now;
        if (activity.tool === 'terminal') {
          activity.terminalState = 'exited';
          activity.terminalOutcome = 'canceled';
          activity.terminalCompletedAt = now;
        }
      }
    }
    for (const operation of session.toolOperations) {
      if (operation.intentId === intent.id && operation.state === 'running') {
        operation.state = 'failed';
        operation.error = 'Iris restarted before the tool operation settled.';
        operation.completedAt = now;
      }
    }
    for (const call of session.invokes) {
      if (call.intentId === intent.id && call.state === 'running') {
        call.state = 'holding';
        call.error = message;
        delete call.completedAt;
      }
    }
    for (const attempt of session.invokeAttempts) {
      if (attempt.intentId === intent.id && attempt.state === 'running') {
        attempt.state = 'aborted';
        attempt.error = message;
        attempt.completedAt = now;
      }
    }
    for (const turn of session.turns) {
      if (turn.intentId === intent.id && turn.state === 'running') {
        turn.state = 'settled';
        turn.settledAt = now;
      }
    }
  }
  session.state = 'paused';
  session.mailboxPaused = true;
  delete session.stopRequestedIntentId;
  delete session.terminalSupervisionAlert;
  return session;
}

function isInterrupted(session: AgentSessionAggregate): boolean {
  return session.state === 'starting' || session.state === 'running' || session.state === 'waiting-tool' ||
    session.state === 'retry-wait' || session.state === 'stopping';
}

async function readProjectIndex(path: string, projectRoot: string): Promise<ProjectIndex> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (isRecord(value) && value.version === IRIS_AGENT_SESSION_STORE_VERSION &&
      value.projectRoot === projectRoot && Array.isArray(value.sessionIds) &&
      value.sessionIds.every((id) => typeof id === 'string')) {
      return value as unknown as ProjectIndex;
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  return { version: IRIS_AGENT_SESSION_STORE_VERSION, projectRoot, sessionIds: [] };
}

async function readSnapshot(path: string): Promise<SessionSnapshot | null> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    return isSessionSnapshot(value) ? value : null;
  } catch (error) {
    if (isMissing(error)) return null;
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * Reads the final complete journal record without scanning or parsing the
 * history before it. An incomplete crash tail is ignored. A complete but
 * malformed tail returns null so an otherwise valid archived snapshot remains
 * listable; full replay still reports that corruption when the user reopens it.
 */
async function readLastCompleteJournalRecord(
  path: string,
): Promise<Pick<JournalRecord, 'revision' | 'journalHash'> | null> {
  let journal: Awaited<ReturnType<typeof open>> | null = null;
  try {
    journal = await open(path, 'r');
    const { size } = await journal.stat();
    if (size === 0) return null;
    let bytesToRead = Math.min(size, 64 * 1024);
    while (true) {
      const start = size - bytesToRead;
      const buffer = Buffer.allocUnsafe(bytesToRead);
      const { bytesRead } = await journal.read(buffer, 0, bytesToRead, start);
      const data = buffer.subarray(0, bytesRead);
      let lineEnd = data.length;
      if (data[lineEnd - 1] === 0x0a) {
        lineEnd -= 1;
      } else {
        lineEnd = data.lastIndexOf(0x0a, lineEnd - 1);
        if (lineEnd < 0) {
          if (start === 0) return null;
          bytesToRead = Math.min(size, bytesToRead * 2);
          continue;
        }
      }
      if (lineEnd > 0 && data[lineEnd - 1] === 0x0d) lineEnd -= 1;
      const previousNewline = data.lastIndexOf(0x0a, lineEnd - 1);
      if (previousNewline < 0 && start > 0) {
        bytesToRead = Math.min(size, bytesToRead * 2);
        continue;
      }
      const line = data.subarray(previousNewline + 1, lineEnd).toString('utf8').trim();
      if (!line) return null;
      const value: unknown = JSON.parse(line);
      return isJournalRecord(value)
        ? { revision: value.revision, journalHash: value.journalHash }
        : null;
    }
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) return null;
    throw error;
  } finally {
    await journal?.close();
  }
}

async function discoverSessionId(journalPath: string): Promise<string | null> {
  try {
    const firstLine = (await readFile(journalPath, 'utf8')).split(/\r?\n/u).find(Boolean);
    if (!firstLine) return null;
    const value: unknown = JSON.parse(firstLine);
    if (!isJournalRecord(value)) return null;
    const created = value.transaction.events[0];
    return created?.type === 'session.created' && isRecord(created.session) && typeof created.session.id === 'string'
      ? created.session.id
      : null;
  } catch {
    return null;
  }
}

function isSessionSnapshot(value: unknown): value is SessionSnapshot {
  return isRecord(value) && value.version === IRIS_AGENT_SESSION_STORE_VERSION &&
    typeof value.revision === 'number' && typeof value.journalHash === 'string' &&
    isAgentSession(value.session);
}

function isJournalRecord(value: unknown): value is JournalRecord {
  return isRecord(value) && value.version === IRIS_AGENT_SESSION_STORE_VERSION &&
    typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision > 0 &&
    typeof value.previousHash === 'string' && typeof value.journalHash === 'string' &&
    typeof value.committedAt === 'number' &&
    isAgentDomainTransaction(value.transaction);
}

function isAgentSession(value: unknown): value is AgentSessionAggregate {
  return isRecord(value) && value.kind === 'iris-agent' && typeof value.id === 'string' &&
    typeof value.projectRoot === 'string' && typeof value.revision === 'number' &&
    Array.isArray(value.activeIntentIds) && Array.isArray(value.intents) && Array.isArray(value.turns) &&
    Array.isArray(value.invokes) && Array.isArray(value.invokeAttempts) && Array.isArray(value.timeline) &&
    Array.isArray(value.toolOperations) &&
    Array.isArray(value.requestFacts) && isRecord(value.injection);
}

function isProviderContextBundle(value: unknown): value is IrisAgentProviderContextBundle {
  return isRecord(value) && value.schemaVersion === 3 && value.kind === 'provider-context-bundle' &&
    typeof value.sessionId === 'string' && typeof value.intentId === 'string' &&
    isProviderContextBundleBody(value);
}

function isProviderContextBundleBody(value: Record<string, unknown>): value is Record<string, unknown> & {
  createdAt: number;
  assembledInput: { available: boolean };
  contextStage: 'provider-payload';
  compaction: 'disabled';
  runtimeIdentity?: NonNullable<IrisAgentProviderContextBundle['runtimeIdentity']>;
  calls: IrisAgentProviderContextBundle['calls'];
} {
  return typeof value.createdAt === 'number' && isRecord(value.assembledInput) &&
    typeof value.assembledInput.available === 'boolean' && value.contextStage === 'provider-payload' &&
    value.compaction === 'disabled' &&
    (value.runtimeIdentity === undefined || isProviderRuntimeIdentity(value.runtimeIdentity)) &&
    Array.isArray(value.calls) && value.calls.every(isProviderContextIndexCall);
}

function isProviderRuntimeIdentity(
  value: unknown,
): value is NonNullable<IrisAgentProviderContextBundle['runtimeIdentity']> {
  return isRecord(value) && typeof value.appVersion === 'string' &&
    typeof value.protocolVersion === 'number' && typeof value.sessionRevision === 'number' &&
    typeof value.workerEpoch === 'number';
}

function isProviderContextIndexCall(
  value: unknown,
): value is IrisAgentProviderContextBundle['calls'][number] {
  return isRecord(value) && typeof value.index === 'number' && typeof value.capturedAt === 'number' &&
    typeof value.provider === 'string' && typeof value.model === 'string' &&
    typeof value.api === 'string' && typeof value.jsonFile === 'string' &&
    typeof value.textFile === 'string' && typeof value.sha256 === 'string';
}

function isProviderContextCall(value: unknown): value is IrisAgentProviderContextCall {
  return isRecord(value) && typeof value.index === 'number' && typeof value.capturedAt === 'number' &&
    typeof value.provider === 'string' && typeof value.model === 'string' && typeof value.api === 'string' &&
    'payload' in value;
}

function journalHash(value: {
  version: number;
  revision: number;
  previousHash: string;
  committedAt: number;
  transaction: AgentDomainTransaction;
}): string {
  return sha256(JSON.stringify(value));
}

function projectKey(projectRoot: string): string {
  return sha256(resolve(projectRoot)).slice(0, 24);
}

async function copyImmutableArtifactTreeIfPresent(source: string, target: string): Promise<void> {
  const exists = await lstat(source).then(() => true, (error: unknown) => {
    if (isMissing(error)) return false;
    throw error;
  });
  if (!exists) return;
  await copyImmutableArtifactTree(source, target);
}

async function copyImmutableArtifactTree(source: string, target: string): Promise<void> {
  const metadata = await lstat(source);
  if (metadata.isSymbolicLink()) {
    throw new Error('Iris Agent cannot branch a symbolic-link artifact.');
  }
  if (metadata.isFile()) {
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target, fsConstants.COPYFILE_EXCL);
    return;
  }
  if (!metadata.isDirectory()) {
    throw new Error('Iris Agent cannot branch a special-file artifact.');
  }
  const targetExists = await lstat(target).then(() => true, (error: unknown) => {
    if (isMissing(error)) return false;
    throw error;
  });
  if (targetExists) throw new Error('Iris Agent branch artifact target already exists.');
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source)) {
    await copyImmutableArtifactTree(join(source, entry), join(target, entry));
  }
}

async function assertImmutableArtifactPath(root: string, target: string): Promise<void> {
  assertInside(root, target);
  const segments = relative(resolve(root), resolve(target)).split(sep);
  let current = resolve(root);
  for (const segment of ['', ...segments]) {
    if (segment) current = join(current, segment);
    const metadata = await lstat(current);
    if (metadata.isSymbolicLink()) {
      throw new Error('Iris Agent cannot branch an artifact through a symbolic link.');
    }
    if (current !== resolve(target) && !metadata.isDirectory()) {
      throw new Error('Iris Agent branch artifact path crosses a non-directory.');
    }
  }
}

function assertInside(parent: string, target: string): void {
  const rel = relative(resolve(parent), resolve(target));
  if (rel === '' || rel === '..' || rel.startsWith('..' + sep)) {
    throw new Error('Iris Agent storage path escaped its project store.');
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sameAnchor(left: IrisAgentAnchor, right: IrisAgentAnchor): boolean {
  return left.kind === right.kind && left.path === right.path;
}

function metaOfAggregate(
  session: AgentSessionAggregate,
  journalHash: string,
): ArchivedAgentSessionMeta {
  const byId = new Map(session.intents.map((intent) => [intent.id, intent]));
  const traceIntents = session.activeIntentIds.flatMap((id) => {
    const intent = byId.get(id);
    return intent ? [intent] : [];
  });
  const lastUserMessage = [...traceIntents]
    .reverse()
    .find((intent) => intent.content.trim())
    ?.content.trim() ?? '';
  return {
    id: session.id,
    anchor: { ...session.anchor },
    displayName: session.displayName,
    state: session.state,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    revision: session.revision,
    journalHash,
    closed: isAgentSessionClosed(session),
    intentCount: traceIntents.length,
    lastUserMessage: lastUserMessage.slice(0, 160),
    ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}),
  };
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT';
}

function attachmentKey(
  attachment: Pick<IrisAgentAttachment, 'id' | 'mimeType'>,
): string {
  return `${attachment.id}:${attachment.mimeType}`;
}

/** Every persisted descriptor that currently owns attachment bytes. */
function referencedAttachmentKeys(session: AgentSessionAggregate): Set<string> {
  const references: Array<Pick<IrisAgentAttachment, 'id' | 'mimeType'>> = [];
  for (const intent of session.intents) references.push(...(intent.attachments ?? []));
  for (const entry of session.mailbox) references.push(...(entry.attachments ?? []));
  for (const turn of session.turns) {
    for (const result of turn.toolResults) references.push(...(result.attachments ?? []));
  }
  for (const activity of session.timeline) {
    if (activity.kind === 'tool' && activity.imageAttachment) references.push(activity.imageAttachment);
  }
  return new Set(references.map(attachmentKey));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
