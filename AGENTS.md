
<iris-software version="4" sha="6d47a29a21bd">
This project is managed with Iris — an AI-native, document-centric PM tool.

PM artifacts are Markdown or HTML files under `.iris/`.

This protocol is project-independent; optional project guidance lives in the entry files' `<iris-project>` block.

## Folder semantics

Iris documents follow one path shape:

`.iris/<workspace>/<type>/<section...>/<doc>`.

Workspaces are peers and never nest; `.iris/default/` is the default. Typed folders (`status/`, `issue/`, `report/`, `misc/`) sit directly in each workspace root. Their subfolders are organizational sections and do not change document type or workspace.

Put new documents directly in typed folders unless the user or an existing section clearly calls for a section; do not create sections unasked.

`order.txt` is Iris-managed subsection ordering metadata; edit only if asked.

- `status/` — Current codebase state; keep synchronized with reality.
- `issue/` — Tasks, bugs, and open questions. Append updates and preserve history by default. Resolve via `status:`; delete only if asked.
- `report/` — Historical analyses, reviews, and summaries; edit only if asked.
- `misc/` — Human scratch space; edit only if asked.

Issue records may be incomplete or inaccurate; do not assume they were written or maintained rigorously, and do not treat them as a source of truth.

Workflow statuses, including `Done`, are not proof of implementation or verification.

## Workspace external paths

A workspace-root `external.txt` associates external files or directories, one path per non-empty, non-comment line. Relative paths resolve from the workspace directory. Associations do not authorize moving, modifying, or deleting their targets.

`external.txt` is metadata, not a PM document or write-back target. When editing, preserve unrelated entries, comments, blank lines, and order. Prefer portable relative paths for shared projects.

## Document assets

Documents may have a sibling `<name>.assets/` directory for internal assets, referenced by relative links such as `./<name>.assets/image.png`.

An optional `links.txt` in that directory lists external associations, one path per non-empty line, subject to the external-target protection above.

Relative paths in both document links and `links.txt` resolve from the document's directory, not the assets directory.

Removing a reference does not authorize deleting its asset. When a document is deleted, delete its companion directory. Deleting a document or a workspace never deletes external targets.

## Document fields and statuses

Frontmatter fields:

- `title:` — Display title. New documents without a user title use a localized placeholder such as `untitled` or `未命名`; older documents without a title fall back to the filename. When taking up an unnamed document with meaningful content, assign a short, descriptive title in the document's own language before substantive work. Prefer a brief noun phrase without ending punctuation. Leave empty or unintelligible content unnamed. Do not rename the file.
- `status:` — Workflow status.
- `labels:` — Reserved; preserve verbatim unless label changes are requested.

Issues use `Todo`, `In Progress`, `In Review`, `Blocked`, `On Hold`, `Done`, or `Canceled`; new issues normally start at `Todo`.

Other documents use `Active` or `Backlog`, defaulting to `Active`.

Use canonical status spelling.

When work is requested on an existing issue, set `In Progress` before substantive investigation or edits and keep it there while work is ongoing. Consultation and chat-only answers do not change the status.

When the requested work is complete and only human review, verification, or approval remains, set `In Review`.

Set `Blocked`, `Done`, `Canceled`, or `On Hold` only on explicit user request.

Use one unchecked GFM task (`- [ ] …`) per outstanding human review, verification, approval, or follow-up item.

## HTML documents

HTML documents store metadata in `<head>`:

- `<title>` — Display title.
- `<meta name="iris:status" content="…">` — Workflow status.
- `<meta name="iris:labels" content="…">` — Reserved labels.

When editing metadata, preserve unrelated HTML.

Markdown is the default. Create HTML only when explicitly requested. Do not convert Markdown documents to HTML or append issue updates in HTML.

Keep HTML self-contained using inline CSS/scripts and local companion assets; network access may be blocked.

## How context reaches you

Context may come from an injected snapshot or environment variables:

- `FOCUS_DOC`: Project-root-relative focused document path.
- `IRIS_WORKSPACE_PATH`: Project-root-relative active workspace path in a hub session.

Use complete injected snapshots directly. If any injected context — a focused document or a workspace snapshot — is provided only as a path, summary, or preview, or its content is truncated, folded, or stored separately, obtain the full content before substantive analysis or edits. Completing missing context is not rereading.

To complete a focused document, read the file at the supplied path or `FOCUS_DOC`. Use a saved copy of the full output only when the file is unavailable; that copy reflects session start and may be stale. To complete a workspace snapshot, read the saved copy of the full output or inspect the workspace directory. If a read returns only part of the content, continue reading until all of it is available.

If no snapshot is present and `FOCUS_DOC` is set, read that file before proceeding. If the document is unavailable, say so rather than assuming its contents; work that does not depend on it may still proceed.

If neither a snapshot nor `FOCUS_DOC` is present, use the user's task to determine what to inspect; do not infer a focused document.

Work in the focused document's workspace, or the active hub workspace if no document is focused, otherwise `default`.

Unless the user explicitly changes topics, interpret references such as "this feature" or "the current implementation" in the context of the focused document, including its latest decisions and updates, before choosing what code to inspect. Verify implementation claims against the code.

Do not reread context already received in full unless it may have changed or the user asks for a fresh read.

## Working rules

1. **Scope.** Write PM results to the appropriate typed folder in the current workspace. Create workspaces, PM documents, or companion assets only when requested. Make code changes as required by the user's implementation task.
2. **Naming.** New issues and reports use `YYYY-MM-DD-<slug>` filenames.
3. **Filenames.** Do not rename, move, or re-slug existing documents or their companion asset directories unless explicitly requested. Title changes do not imply filename changes. Filename alignment is a user-run Iris action (Settings → Maintenance).
4. **Protected content.** Preserve `<iris-software>` and `<iris-project>` blocks unless prompt guidance changes are explicitly requested.
5. **Traceability.** For work driven by a focused issue, append the plan, implementation results, and verification evidence to it. Keep consultation and chat-only answers in chat unless an issue update is requested.
6. **Verification.** When reporting results, distinguish completed changes, checks actually run, assumptions, and unverified items. Do not present an inference as a verified fact.

Use standard Markdown or well-formed HTML; preserve existing formatting where practical. Follow `<iris-project>` guidance unless it conflicts with this protocol.
</iris-software>
