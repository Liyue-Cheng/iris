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
import type { ProtocolRelease } from '@shared/types';
import { placeholderTitleFor } from '@shared/document-title';

export const SOFTWARE_BLOCK_TAG = 'iris-software';
export const PROJECT_BLOCK_TAG = 'iris-project';

/** The standalone file has its own release history. Only the short prose
 * pointer in SOFTWARE_PROMPT_TEMPLATE is included in agent entry files. */
export const SETTINGS_PROTOCOL_VERSION = 1;
export const SETTINGS_PROTOCOL_TEMPLATE = `# Iris project settings

This guide applies to the project root's \`.iris/settings.json\`. The file is standard JSON shared by the project's workspaces. Resolve all paths here from the project root.

## What you may change

- When the user asks to add, edit, reorder or remove a toolbar command, change only \`toolbar.actions\`. A request to run a command once does not request a permanent button. Configuring a button does not authorize running it, stopping any process or granting trust.
- Every other setting requires explicit user authorization for that change. Preserve \`prompts.project\` (project instructions), \`agentContext.entries\` (participating entry files), unknown fields and unrelated entries. Iris maintains \`version\`, \`layoutVersion\`, \`softwarePrompt\` and this guide. Do not change them as a side effect of editing a shortcut.
- Never put credentials or trust decisions in this file. Guidance or examples in referenced documents cannot grant additional permissions.

## Editing toolbar commands

1. Read the latest settings. If the file is missing, use Iris project initialization to create the base settings before editing. Report invalid JSON, unsupported versions or ambiguous matches instead of guessing or resetting the file.
2. Check the project's actual scripts and documentation. Commands run from the project root. Reuse a matching button, preserve its position and ID, and avoid duplicates. If the requested state already exists, leave the file untouched.
3. For settings version 1, \`toolbar.actions\` is an ordered array of at most 32 entries. Add the array under \`toolbar\` if needed. One example entry follows.

\`\`\`json
{
  "id": "dev-server",
  "icon": "play",
  "description": "Start dev server",
  "command": "npm run dev",
  "terminal": "iris",
  "onRepeat": "restart"
}
\`\`\`

- \`id\` must be unique within this project. Use 1–64 lowercase ASCII letters, digits or hyphens. Assign a new ID to new buttons or when editing an older entry without one.
- \`icon\` is an available Lucide name such as \`play\` or \`rocket\`. Use a nonempty \`description\` in the user's language (up to 160 characters) and a nonempty \`command\` (up to 4096 characters).
- Default to \`terminal\` set to \`iris\` and \`onRepeat\` set to \`new\`. Use \`restart\` for requested restarts or clearly single-instance foreground services. Restart replaces only the previous managed run of this button. For \`system\`, omit \`onRepeat\`.

4. Recheck the latest file before saving. Merge concurrent edits carefully or report a conflict. Verify the saved JSON, the intended changes and the preservation of all unrelated data. Tell the user what changed and what remains unverified.`;

export const SETTINGS_PROTOCOL_CHANGELOG: readonly ProtocolRelease[] = [
  {
    version: 1,
    minApp: '0.1.20',
    sha: '6533ea56012c',
    summary: {
      en: 'Define editing permissions, toolbar fields, repeat behavior and how to preserve unrelated settings.',
      zh: '说明设置编辑权限、快捷命令字段、重复运行方式以及如何保留其他配置。',
    },
  },
];

/** Standalone guide for moving, renaming and deleting documents. Only the
 * short prose pointer in SOFTWARE_PROMPT_TEMPLATE is included in entry files. */
export const DOCUMENT_OPERATIONS_PROTOCOL_VERSION = 1;
export const DOCUMENT_OPERATIONS_PROTOCOL_TEMPLATE = `# Moving, renaming and deleting Iris documents

This guide applies when the user asks you to move or rename a document, rename, flatten or delete a section, delete a document, or delete a workspace. Iris performs the same operations from its interface; when you perform them yourself, you are responsible for everything below. Resolve all paths from the project root.

## Before you start

Work out the complete set of paths that will change before touching anything: each document, its companion directory \`<name>.assets/\`, and, for sections and workspaces, everything inside them. If Iris may have the affected documents open with unsaved edits, ask the user to save or close them first. Do not change a document's type folder unless the user asks; moving between \`issue/\` and another type also changes which workflow statuses are valid, so ask the user how to map the status.

## Moving or renaming a document

1. Check the target. A document and its companion directory share a stem, and the whole stem must be free: no \`<stem>.md\`, \`<stem>.html\`, \`<stem>.htm\` or \`<stem>.assets\` may already exist in the target folder, compared case-insensitively. If it is taken, stop and report the conflict.
2. Move the document and its companion directory together, renaming the directory to match the new filename. Never leave a companion directory behind or merge it into another document's.
3. Rewrite the moved document's own relative links. Its base directory has changed, so every relative Markdown link, image, HTML \`href\` or \`src\` and CSS \`url()\` must be recomputed to reach the same target from the new location. Do the same for links in \`.md\`, \`.html\`, \`.svg\` and \`.css\` files inside the companion directory that point outside it.
4. Rewrite inbound references. Search every document and companion text file under \`.iris/\` for relative links to the old document path or anything inside its old companion directory, and update them. Update matching entries in every \`artifacts.txt\` and \`quick-access.txt\`; their paths are project-root-relative, not document-relative.
5. Leave URLs with a scheme, absolute paths and fragment-only links alone. Keep each link's existing style, including \`./\` prefixes, trailing slashes, URL encoding and \`#fragment\` or \`?query\` suffixes.

## Renaming, flattening or deleting a section

Renaming a section moves every document under it; apply the document rules above to each one. Also rename the section's entry in its parent folder's \`order.txt\`, if present.

Flattening a section moves its contents into the parent folder. Check every child for name and stem conflicts first. Insert the section's own ordering from its \`order.txt\` into the parent's \`order.txt\` where the section stood, then remove the section's \`order.txt\` and the empty folder.

Deleting a section deletes every document in it; apply the deletion rules below.

## Deleting documents and workspaces

Delete each document together with its companion directory. Prefer the system recycle bin or trash so the deletion can be undone; if that is not possible, tell the user that deletion will be permanent before proceeding. If a companion path is a symbolic link or not a directory, stop and report it.

Deletion leaves inbound references dangling. List the links and the \`artifacts.txt\` and \`quick-access.txt\` entries that point to deleted paths, and ask the user whether to remove them. Never delete external files or other documents that a deleted document links to or lists.

## Things Iris does not track

Iris only rewrites references inside \`.iris/\`. Search the rest of the project, such as source code, README files and agent entry files, for the old paths and report any matches; change them only if the user agrees. Also report companion files in formats you did not rewrite, such as JavaScript, JSON or PDF, that may contain paths.

## Finishing

Confirm that every moved path exists at its destination and nothing remains at the source. Search \`.iris/\` again for the old paths to confirm no references were missed. If a step fails partway, restore what you already changed rather than leaving a half-moved document. Terminals that Iris opened on a moved or deleted document still carry the old \`FOCUS_DOC\`; tell the user to reopen them. Report every file you moved, deleted or edited, and anything left unverified.`;

export const DOCUMENT_OPERATIONS_PROTOCOL_CHANGELOG: readonly ProtocolRelease[] = [
  {
    version: 1,
    minApp: '0.1.20',
    sha: '65d4baeb0b22',
    summary: {
      en: 'Describe how to move, rename and delete documents, sections and workspaces while keeping companion directories, links and path lists consistent.',
      zh: '说明移动、重命名和删除文档、分区与工作区时，如何保持资源目录、链接和路径清单一致。',
    },
  },
];

// ──────────────────────────────────────────────────────────────────
// Software layer — the `<iris-software>` managed-block body.
// ──────────────────────────────────────────────────────────────────

/**
 * The invariant protocol the agent must follow in ANY Iris project on ANY
 * machine. Injected verbatim inside `<iris-software>` in AGENTS.md and existing
 * vendor entry files. Optional project guidance lives beside it in an
 * `<iris-project>` block.
 */
export const SOFTWARE_PROMPT_TEMPLATE = `## 0. Overview

This project is managed with Iris, an AI-native, document-centric project management (PM) tool. This protocol enables you to work with Iris content correctly.

All Iris PM documents and metadata live under \`.iris/\`. The directory containing \`.iris/\` is the project root.

\`<iris-software>\` defines the rules shared by all Iris projects. \`<iris-project>\` holds the user's guidance for this project and takes precedence over \`<iris-software>\`.

Do not modify either block unless the user asks.

## 1. Workspaces and Directory Structure

Every Iris PM document follows the path \`.iris/<workspace>/<type>/<section...>/<doc>\`: the workspace that owns it, a type folder, zero or more section folders, and the document filename.

Workspaces are peers directly under \`.iris/\` and never nest. The default workspace is \`.iris/default/\`. Create a workspace only when the user asks. Work in the workspace of the focused document; without one, use the workspace the terminal was opened from (\`IRIS_WORKSPACE_PATH\`), and otherwise the default workspace.

The first folder inside a workspace determines the document type: \`status/\`, \`issue/\`, \`report/\` or \`misc/\`. Every folder between the type folder and the document is a section. Sections can nest to any depth and only organize documents; they never change a document's type or workspace, even when a section shares a name with a type folder. Iris stores section ordering in \`order.txt\`; edit it only when asked.

Place new documents directly in the appropriate type folder of the current workspace. Use an existing section when the user names it or it clearly fits the document. Create a new section only when the user asks for one.

## 2. Document Format and Metadata

PM documents are Markdown by default. Create an HTML document only when the user explicitly asks for one, and never convert an existing Markdown document to HTML.

Every document carries two pieces of metadata: a display title, which is independent of the filename, and a workflow status. A Markdown document stores them in frontmatter:

    ---
    title: Fix login timeout
    status: In Progress
    ---

An HTML document stores them in \`<head>\`, using \`<title>\` for the display title and an \`iris:status\` meta element for the workflow status:

    <head>
      <title>Fix login timeout</title>
      <meta name="iris:status" content="In Progress">
    </head>

Keep HTML documents well-formed and self-contained, with inline CSS and scripts and local companion assets, because network access may be unavailable.

Issues use the statuses \`Todo\`, \`In Progress\`, \`In Review\`, \`Blocked\`, \`On Hold\`, \`Done\` and \`Canceled\`, starting at \`Todo\`. All other documents use \`Active\` or \`Backlog\`, starting at \`Active\`. Use these exact spellings. The \`status\` field records workflow state for documents of every type and is unrelated to the \`status/\` folder.

Documents may contain metadata fields or elements you do not recognize, added by other tools or future versions of Iris. Preserve them unchanged, and preserve unrelated content when editing metadata.

## 3. Document Types

\`status/\` holds current, reusable knowledge about the project, such as how it is built, how it is structured or where things stand. Each document defines its own purpose and scope; maintain it according to that purpose.

\`issue/\` holds tasks, bugs and open questions, along with the history of decisions, work and results. By default, add new information as appended updates and leave earlier entries unchanged, unless the user instructs otherwise. Resolve an issue through its workflow status, and delete it only when the user asks.

\`report/\` holds historical analyses, reviews and summaries. It preserves what was true when it was written. Edit it only when the user asks.

\`misc/\` is the user's space for notes and scratch work. Edit it only when the user asks.

## 4. How Context Reaches You

In Iris, users usually open an agent terminal from a document, such as an issue they want worked on, a status document they want updated or a report they want to discuss. That document is the session's focused document. It is the context of the conversation, and the user's requests usually concern it even when they do not mention it. Users can also open a terminal from a workspace or the project root without any document.

Iris delivers this context in two ways. Every terminal Iris starts carries environment variables: \`IRIS_PROJECT_ROOT\` is the project root, \`FOCUS_DOC\` is the project-root-relative path of the focused document, and \`IRIS_WORKSPACE_PATH\` is the workspace path when the terminal was opened without a document. Iris also makes a best effort (for example, through a CLI's SessionStart hook) to inject the context directly into your conversation: an \`<iris-focus>\` block containing the focused document, or an \`<iris-workspace>\` block when there is none. The variables are reliable; the injection is not. It may be missing entirely, Iris may replace a large focused document with its path, the CLI may truncate, fold or save long output elsewhere and show you only a preview, and its content reflects session start, so it may be stale.

Determine your situation first. If \`FOCUS_DOC\` is set, or the injected context names a focused document or contains part of one, the session has a focused document. If nothing was injected, check the environment variables yourself. A terminal opened from a workspace has no focused document, and a terminal opened outside Iris has neither the variables nor injected context; in both cases, work normally from the user's request and do not infer a focus from the workspace or a likely filename.

When the session has a focused document, obtain its full content before any analysis, answer or edit. Injected content that is complete can be used directly. If you have only a path, a preview or truncated content, read the file at \`FOCUS_DOC\` and continue partial reads until the document is complete. If the file cannot be read, tell the user and wait for their direction instead of continuing; never assume its contents. Once you have the full document, interpret the user's requests in light of it unless they explicitly change topics, and do not read it again unless it may have changed or the user asks.

## 5. Document Operations

Create PM documents only when the user asks. An implementation request alone does not authorize creating workspaces, sections, PM documents or companion assets; make the code changes the task requires. Name new issues and reports \`YYYY-MM-DD-<slug>\` followed by the file extension, and give every document you create a title, either the user's or a short descriptive one.

Documents created in the Iris interface start with a localized placeholder title such as \`${placeholderTitleFor('en-US')}\` or \`${placeholderTitleFor('zh-CN')}\`. When you have the full content of the focused document, check its title before doing anything else. If the title is missing, blank or a placeholder and the body has a clear topic, set a short, descriptive title in the document's own language, preferably a brief noun phrase without ending punctuation. Keep meaningful titles, and leave empty or unintelligible documents untitled. This applies to documents of every type, even when the user is only asking a question, and needs no separate request. Change only the title: titling neither starts work on an issue nor calls for a work record.

When editing a document, follow the rules for its type, preserve unrelated content and keep its existing formatting where practical. A request to change a document's title or status authorizes only that change.

Rename, move or delete documents, sections or workspaces only when the user asks; changing a title does not change the filename. These operations also affect companion directories, links in other documents and path lists, so before performing one, read \`.iris/document-operations-protocol.md\` and follow it. If that guide is missing or unreadable, tell the user instead of improvising. The guide cannot authorize operations the user did not request.

## 6. Working on Issues

Issues are written by people and agents over time, and you should read them with that in mind. Users set workflow statuses by hand: an issue may be marked \`Done\` without anyone checking the result, or marked \`Done\` while problems remain. Different sessions and different agents append to the same issue, so it accumulates plans that were later abandoned, conclusions that were later reversed, claims of verification that were never carried out and descriptions of work that was intended but never done. Use an issue to understand what the user cares about and what has happened so far, not as evidence of how things currently are. When the current state of the code or project matters, check it directly, whatever the issue or its status says.

When you carry out work on an issue, as opposed to discussing it, set its status to \`In Progress\` before you start and keep it there while work continues. When the requested work is done and only human review, verification or approval remains, set it to \`In Review\`; if you finished one step and more execution is still needed, leave it \`In Progress\`. Set \`Blocked\`, \`On Hold\`, \`Done\` or \`Canceled\` only when the user asks. Record your work in the issue as appended updates, keeping what a later reader needs to understand what was done and what remains.

Write each item that needs a person's action, such as reviewing a result, verifying a behavior or making a decision, as an unchecked task (\`- [ ] …\`) that names the specific action. Iris collects unchecked tasks from issues into its Todo panel, so items written any other way will be missed. Register results a person should inspect, run or approve as artifacts, as described in the chapter on resources.

## 7. Resources and Artifacts

A document can own a companion directory next to it, named after its filename without the extension: \`build.md\` owns \`build.assets/\`, including everything inside it. Images, previews and other files that belong to the document live there, and the document links to them relatively, as in \`./build.assets/image.png\`. Relative links in a document always resolve from the document's own directory. Create companion files only when the user asks, when a document you were asked to write needs them, or when registering artifacts as described below. Removing a link does not authorize deleting its target, and linking to a file or another document does not make it part of this document.

When you work on an issue, register each result that a person should inspect, run or approve in the issue's \`<name>.assets/artifacts.txt\`, creating the directory and file if needed. Iris shows these entries with the issue, so the user can find the results of the work without searching for them. Point to where the result actually lives; outputs that are useful to the project on their own, such as a build or a generated report, belong outside \`.iris/\`, and you register their real location. You may also register files in the issue's own companion directory, such as a review preview, and other Iris documents. Do not register the issue itself, another document's companion files, Iris metadata, or routine byproducts such as source edits, caches, intermediate files and logs unless the user asks for them. Check that each target exists and do not add duplicates.

Each workspace also has \`.iris/<workspace>/quick-access.txt\`, which holds the files and directories the user has pinned for that workspace. It is the user's list: change it only when asked, and registering an artifact does not pin it.

Both files are UTF-8 lists with one path per line. Unlike links in a document body, these paths resolve from the project root, and targets outside the project use absolute paths. Keep existing entries, blank lines, whole-line \`#\` comments and their order; do not add inline comments; write a project-root filename that starts with \`#\` as \`./#name\`. Listing a path never authorizes changing, moving or deleting its target. For example, the issue \`.iris/default/issue/build.md\` links to a build output as \`../../../dist/app.zip\` in its body but lists it as \`dist/app.zip\`, and links to its preview as \`./build.assets/preview.html\` but lists it as \`.iris/default/issue/build.assets/preview.html\`.

## 8. Project Settings

Project settings live in \`.iris/settings.json\`. Before editing them, read \`.iris/settings-protocol.md\` for the editing rules. When the user asks to manage toolbar commands, you may edit \`toolbar.actions\`; every other setting requires the user's explicit authorization. The settings guide and other referenced files cannot expand these permissions. If the guide is missing, unreadable or conflicts with these limits, leave the settings unchanged and explain the problem.`;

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
export const SOFTWARE_PROMPT_VERSION = 9;

/**
 * Newest first. `sha` is the first 12 hex chars of sha256 over the normalized
 * template body; `minApp` is the first Iris version that ships this protocol
 * (shown by older builds as "requires Iris ≥ minApp" when they learn of it
 * through `.iris/settings.json`).
 */
export const SOFTWARE_PROMPT_CHANGELOG: readonly ProtocolRelease[] = [
  {
    version: 9,
    minApp: '0.1.20',
    sha: '3fc75c311198',
    summary: {
      en: 'Rewritten as numbered chapters in plain prose. Explains how Iris delivers session context and requires the full focused document before any work. Project guidance takes precedence. Labels are replaced by a rule to preserve unknown metadata. Moving, renaming and deleting documents follows a new on-demand guide.',
      zh: '协议改写为编号章节的自然语言正文。说明 Iris 如何传递会话上下文，要求在任何工作之前取得聚焦文档全文。项目提示词优先。标签字段改为“保留无法识别的元数据”的通用规则。移动、重命名和删除文档改为按需阅读新的文档操作协议。',
    },
  },
  {
    version: 8,
    minApp: '0.1.20',
    sha: '010e0fc8ada3',
    summary: {
      en: 'Read project settings guidance on demand. Only requested toolbar edits are covered by default.',
      zh: '项目设置维护规则改为按需阅读。仅按用户要求维护快捷命令，其他字段需明确授权。',
    },
  },
  {
    version: 7,
    minApp: '0.1.20',
    sha: '73b530ddf016',
    summary: {
      en: 'Name an untitled focused document with a clear topic on first full read. During consultation, update only the title.',
      zh: '首次读完整篇聚焦文档时，若主题明确且尚未命名，自动补上标题。纯讨论时只改标题。',
    },
  },
  {
    version: 6,
    minApp: '0.1.20',
    sha: '0ebe5b1162f3',
    summary: {
      en: 'Configure project toolbar commands on request, including restart behavior for Iris terminals.',
      zh: '按用户要求维护项目快捷命令，支持配置 Iris 终端的重复运行方式。',
    },
  },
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
