/**
 * @file src/main/iris-templates.ts
 * @purpose The protocol's canonical prose and optional context templates
 *   (issue: iris软件提示词治理):
 *
 *   - SOFTWARE_PROMPT_TEMPLATE — the invariant protocol mechanics. App-owned
 *     and injected as the `<iris-software>` managed block. Disk edits are
 *     reported as drift and never imported into this built-in source.
 *   Block parsing and synchronization live in software-prompt.ts.
 */
import type { SoftwarePromptRelease } from '@shared/types';
import { placeholderTitleFor } from '@shared/document-title';

export const SOFTWARE_BLOCK_TAG = 'iris-software';
export const PROJECT_BLOCK_TAG = 'iris-project';

// ──────────────────────────────────────────────────────────────────
// Software layer — the `<iris-software>` managed-block body.
// ──────────────────────────────────────────────────────────────────

/**
 * The invariant protocol the agent must follow in ANY Iris project on ANY
 * machine. Injected verbatim inside `<iris-software>` in AGENTS.md and existing
 * vendor entry files. Optional project guidance lives beside it in an
 * `<iris-project>` block.
 */
export const SOFTWARE_PROMPT_TEMPLATE = `This project is managed with Iris — an AI-native, document-centric PM tool.

PM documents are Markdown or HTML files under \`.iris/\`.

This protocol is project-independent; optional project guidance lives in the entry files' \`<iris-project>\` block.

## Folder semantics

Iris documents follow one path shape:

\`.iris/<workspace>/<type>/<section...>/<doc>\`.

Workspaces are peers and never nest; \`.iris/default/\` is the default. Typed folders (\`status/\`, \`issue/\`, \`report/\`, \`misc/\`) sit directly in each workspace root. Their subfolders are organizational sections and do not change document type or workspace.

Put new documents directly in typed folders unless the user or an existing section clearly calls for a section; do not create sections unasked.

\`order.txt\` is Iris-managed subsection ordering metadata; edit only if asked.

- \`status/\` — Current codebase state; keep synchronized with reality.
- \`issue/\` — Tasks, bugs, and open questions. Append updates and preserve history by default. Resolve via \`status:\`; delete only if asked.
- \`report/\` — Historical analyses, reviews, and summaries; edit only if asked.
- \`misc/\` — Human scratch space; edit only if asked.

Issue records may be incomplete or inaccurate; do not assume they were written or maintained rigorously, and do not treat them as a source of truth.

Workflow statuses, including \`Done\`, are not proof of implementation or verification.

## Document resources, artifacts and Quick Access

The document owns its sibling \`<name>.assets/\` directory, including subfolders. Resolve Markdown and HTML links from the document's directory, for example \`./<name>.assets/image.png\`. Removing a reference does not authorize deleting its asset. When deleting a document, remove its companion directory with it. Deleting a document or workspace never deletes external targets.

- For issue work, proactively register each result a person should inspect, run or approve in \`<name>.assets/artifacts.txt\`. This standing request authorizes creating that companion directory and list. Prefer the actual output location. Keep independently useful project outputs outside \`.iris/\`. You can also register this document's own resource files or folders (including review previews) and other Iris PM documents. Their ownership stays unchanged. Do not register private assets of another document, the document itself or Iris metadata.
- Skip routine source edits, caches, intermediate files and logs unless specifically requested as deliverables. Check targets, append new paths without duplicates, describe how each result was made and verified, and leave one unchecked task per outstanding human check. This does not authorize creating extra PM documents.
- A workspace-root \`quick-access.txt\` stores user-pinned files and directories. Change it only on request. Reference occasional background material in the document body.
- Both lists are UTF-8 metadata. Use one file or directory path per line. Relative paths resolve from the project root containing \`.iris/\`. Use absolute paths for targets outside the project. Preserve order, blank lines and whole-line \`#\` comments. No inline comments. Write \`./#name\` for a root filename starting with \`#\`. Registration never authorizes changing, moving or deleting the target.
- For \`.iris/default/issue/build.md\`, use \`../../../dist/app.zip\` in the body and \`dist/app.zip\` in either list. Never write \`../../../dist/app.zip\` in a list. A local preview linked as \`./build.assets/preview.html\` in the body is registered as \`.iris/default/issue/build.assets/preview.html\`.

## Document fields and statuses

Frontmatter fields:

- \`title:\` — Display title. New documents without a user title use a localized placeholder such as \`${placeholderTitleFor('en-US')}\` or \`${placeholderTitleFor('zh-CN')}\`; older documents without a title fall back to the filename. When taking up an unnamed document with meaningful content, assign a short, descriptive title in the document's own language before substantive work. Prefer a brief noun phrase without ending punctuation. Leave empty or unintelligible content unnamed. Do not rename the file.
- \`status:\` — Workflow status.
- \`labels:\` — Reserved; preserve verbatim unless label changes are requested.

Issues use \`Todo\`, \`In Progress\`, \`In Review\`, \`Blocked\`, \`On Hold\`, \`Done\`, or \`Canceled\`; new issues normally start at \`Todo\`.

Other documents use \`Active\` or \`Backlog\`, defaulting to \`Active\`.

Use canonical status spelling.

When work is requested on an existing issue, set \`In Progress\` before substantive investigation or edits and keep it there while work is ongoing. Consultation and chat-only answers do not change the status.

When the requested work is complete and only human review, verification, or approval remains, set \`In Review\`.

Set \`Blocked\`, \`Done\`, \`Canceled\`, or \`On Hold\` only on explicit user request.

Use one unchecked GFM task (\`- [ ] …\`) per outstanding human review, verification, approval, or follow-up item.

## HTML documents

HTML documents store metadata in \`<head>\`:

- \`<title>\` — Display title.
- \`<meta name="iris:status" content="…">\` — Workflow status.
- \`<meta name="iris:labels" content="…">\` — Reserved labels.

When editing metadata, preserve unrelated HTML.

Markdown is the default. Create HTML only when explicitly requested. Do not convert Markdown documents to HTML or append issue updates in HTML.

Keep HTML self-contained using inline CSS/scripts and local companion assets; network access may be blocked.

## How context reaches you

Context may come from an injected snapshot or environment variables:

- \`FOCUS_DOC\`: Project-root-relative focused document path.
- \`IRIS_WORKSPACE_PATH\`: Project-root-relative active workspace path in a hub session.

Use complete injected snapshots directly. If any injected context — a focused document or a workspace snapshot — is provided only as a path, summary, or preview, or its content is truncated, folded, or stored separately, obtain the full content before substantive analysis or edits. Completing missing context is not rereading.

To complete a focused document, read the file at the supplied path or \`FOCUS_DOC\`. Use a saved copy of the full output only when the file is unavailable; that copy reflects session start and may be stale. To complete a workspace snapshot, read the saved copy of the full output or inspect the workspace directory. If a read returns only part of the content, continue reading until all of it is available.

If no snapshot is present and \`FOCUS_DOC\` is set, read that file before proceeding. If the document is unavailable, say so rather than assuming its contents; work that does not depend on it may still proceed.

If neither a snapshot nor \`FOCUS_DOC\` is present, use the user's task to determine what to inspect; do not infer a focused document.

Work in the focused document's workspace, or the active hub workspace if no document is focused, otherwise \`default\`.

Unless the user explicitly changes topics, interpret references such as "this feature" or "the current implementation" in the context of the focused document, including its latest decisions and updates, before choosing what code to inspect. Verify implementation claims against the code.

Do not reread context already received in full unless it may have changed or the user asks for a fresh read.

## Working rules

1. **Scope.** Write PM results to the appropriate typed folder in the current workspace. Create workspaces, PM documents, or companion assets only when requested, including the standing artifact registration request above. Make code changes as required by the user's implementation task.
2. **Naming.** New issues and reports use \`YYYY-MM-DD-<slug>\` filenames.
3. **Filenames.** Do not rename, move, or re-slug existing documents or their companion asset directories unless explicitly requested. Title changes do not imply filename changes. Filename alignment is a user-run Iris action (Settings → Maintenance).
4. **Protected content.** Preserve \`<iris-software>\` and \`<iris-project>\` blocks unless prompt guidance changes are explicitly requested.
5. **Traceability.** For work driven by a focused issue, append the plan, implementation results, and verification evidence to it. Keep consultation and chat-only answers in chat unless an issue update is requested.
6. **Verification.** When reporting results, distinguish completed changes, checks actually run, assumptions, and unverified items. Do not present an inference as a verified fact.

Use standard Markdown or well-formed HTML; preserve existing formatting where practical. Follow \`<iris-project>\` guidance unless it conflicts with this protocol.`;

// ──────────────────────────────────────────────────────────────────
// Software prompt versioning (issue: 实现提示词的版本管理).
// ──────────────────────────────────────────────────────────────────

/**
 * Integer protocol version of SOFTWARE_PROMPT_TEMPLATE, stamped into the
 * managed block as `<iris-software version="N" sha="…">`. It is independent
 * from the app version: bump it (by exactly 1) ONLY when the template body
 * changes, and add a matching SOFTWARE_PROMPT_CHANGELOG entry at the top.
 * software-prompt-version.test.ts fails when the body changes without a bump.
 *
 * Version ordering is what lets an older Iris recognize a block written by a
 * newer one and refuse to overwrite (downgrade) it.
 */
export const SOFTWARE_PROMPT_VERSION = 5;

/**
 * Newest first. `sha` is the first 12 hex chars of sha256 over the normalized
 * template body; `minApp` is the first Iris version that ships this protocol
 * (shown by older builds as "requires Iris ≥ minApp" when they learn of it
 * through `.iris/settings.json`).
 */
export const SOFTWARE_PROMPT_CHANGELOG: readonly SoftwarePromptRelease[] = [
  {
    version: 5,
    minApp: '0.1.20',
    sha: '0c9494999ac5',
    summary: {
      en: 'Register review outputs in artifacts.txt. Quick Access and artifacts use project-relative paths and whole-line comments.',
      zh: '主动将待验收成果登记到 artifacts.txt。快速访问和产物清单统一采用项目根目录相对路径，支持整行注释。',
    },
  },
  {
    version: 4,
    minApp: '0.1.18',
    sha: '6d47a29a21bd',
    summary: {
      en: 'Condensed protocol text. Injected context that arrives only as a path, summary, or preview, or is truncated, folded, or stored separately, must be read in full before substantive work; completing missing context is not rereading. References such as "this feature" resolve against the focused document and its latest decisions. Consultation does not change an issue status.',
      zh: '精简协议正文。注入的上下文若只给出路径、摘要或预览，或被截断、折叠、另存，须在实质工作前补读完整内容；补全缺失上下文不算重复读取。“这个功能”等指代默认结合聚焦文档及其最新决定理解。纯咨询不改变 issue 状态。',
    },
  },
  {
    version: 3,
    minApp: '0.1.18',
    sha: '6d855f297628',
    summary: {
      en: 'Localized placeholder titles; name documents with real content before substantive work. Filename alignment is a user-run maintenance action; agents do not rename documents or companion assets on their own.',
      zh: '本地化占位标题；对已有实际内容的未命名文档，在实质工作前补标题。文件名对齐由用户通过维护功能发起，Agent 不自行改名文档或资源目录。',
    },
  },
  {
    version: 2,
    minApp: '0.1.17',
    sha: '80c0156522ea',
    summary: {
      en: 'Document assets: every relative path is anchored on the file it belongs to. Links inside a document and its links.txt resolve from the document\'s directory; a workspace external.txt resolves from that workspace.',
      zh: '文档资产：相对路径一律以所属文件为基准。文档内链接与 links.txt 相对文档目录解析，工作区 external.txt 相对工作区目录解析。',
    },
  },
  {
    version: 1,
    minApp: '0.1.8',
    sha: '4ce52d4c8aaf',
    summary: {
      en: 'First versioned protocol: blocks are stamped with version/sha; documents order.txt in typed folders and sections.',
      zh: '首个带版本号的协议：块头写入 version/sha；补充类型文件夹与分区中 order.txt 的说明。',
    },
  },
];

/**
 * Bodies shipped by Iris releases before blocks were stamped (sha → the last
 * Iris version observed shipping it). An unstamped block whose body matches
 * one of these is a pristine older protocol and is upgraded automatically;
 * anything else unstamped is treated as hand-modified.
 */
export const LEGACY_SOFTWARE_PROMPT_HASHES: Readonly<Record<string, string>> = {
  '165027499160': '0.1.7',
  '8426e4cf336a': '0.1.3',
  '93047fb5d89d': '0.1.0-beta.26',
  ecf208d3dad3: '0.1.0-beta.24',
  '56d0b7b1942d': '0.1.0-beta.23',
  '9ab73d78d910': '0.1.0-beta.22',
  '837f6ac43381': '0.1.0-beta.21',
  '4589e89aeec1': '0.1.0-beta.10',
  '59b7b5153946': '0.1.0-beta.9',
  '39114a528a5d': '0.1.0-beta.5',
  faa6c5db7eaa: '0.1.0-beta.1',
  '015168036310': '0.0.2-alpha.9',
  e24e98a5b8d2: '0.0.2-alpha.8',
  '787bcd6a3a44': '0.0.2-alpha.7',
};

// ──────────────────────────────────────────────────────────────────
// AGENTS.md guidance — now the `<iris-software>` managed block.
// ──────────────────────────────────────────────────────────────────

/**
 * Marker used for idempotent detect/upsert of the Iris block in entry files.
 * Switched from the old `## Project management (Iris)` heading to the opening
 * tag: the block is now tag-delimited, so the tag IS the boundary.
 */
export const AGENTS_GUIDANCE_MARKER = `<${SOFTWARE_BLOCK_TAG}`;

/**
 * Well-known agent-specific entry files other tools read from the project
 * root. Iris standardizes on `AGENTS.md` and owns the `<iris-software>` block;
 * for these vendor entries it MAINTAINS the block in any that already exist
 * (it never creates a new vendor file — that would grow a zoo). `AGENTS.md` is
 * deliberately absent: it is the standard entry Iris owns and always writes.
 */
export const FOREIGN_AGENT_ENTRIES: readonly string[] = [
  'CLAUDE.md',
  'GEMINI.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  '.github/copilot-instructions.md',
];
