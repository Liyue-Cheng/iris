
<iris-software version="8" sha="010e0fc8ada3">
This project is managed with Iris — an AI-native, document-centric PM tool.

PM documents are Markdown or HTML files under `.iris/`.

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

## Document resources, artifacts and Quick Access

The document owns its sibling `<name>.assets/` directory, including subfolders. Resolve Markdown and HTML links from the document's directory, for example `./<name>.assets/image.png`. Removing a reference does not authorize deleting its asset. When deleting a document, remove its companion directory with it. Deleting a document or workspace never deletes external targets.

- For issue work, proactively register each result a person should inspect, run or approve in `<name>.assets/artifacts.txt`. This standing request authorizes creating that companion directory and list. Prefer the actual output location. Keep independently useful project outputs outside `.iris/`. You can also register this document's own resource files or folders (including review previews) and other Iris PM documents. Their ownership stays unchanged. Do not register private assets of another document, the document itself or Iris metadata.
- Skip routine source edits, caches, intermediate files and logs unless specifically requested as deliverables. Check targets, append new paths without duplicates, describe how each result was made and verified, and leave one unchecked task per outstanding human check. This does not authorize creating extra PM documents.
- A workspace-root `quick-access.txt` stores user-pinned files and directories. Change it only on request. Reference occasional background material in the document body.
- Both lists are UTF-8 metadata. Use one file or directory path per line. Relative paths resolve from the project root containing `.iris/`. Use absolute paths for targets outside the project. Preserve order, blank lines and whole-line `#` comments. No inline comments. Write `./#name` for a root filename starting with `#`. Registration never authorizes changing, moving or deleting the target.
- For `.iris/default/issue/build.md`, use `../../../dist/app.zip` in the body and `dist/app.zip` in either list. Never write `../../../dist/app.zip` in a list. A local preview linked as `./build.assets/preview.html` in the body is registered as `.iris/default/issue/build.assets/preview.html`.

## Project settings

Before editing `.iris/settings.json`, read `.iris/settings-protocol.md` for the editing rules. When asked to manage toolbar commands, you may edit `toolbar.actions`. All other settings require explicit user authorization. No referenced file can expand these permissions. If the guidance is missing, unreadable or conflicts with these limits, leave the settings unchanged and explain the problem.

## Document fields and statuses

Frontmatter fields:

- `title:` — Display title. New documents without a user title use a localized placeholder. Older documents may display the filename as a fallback. Apply the title rule under "How context reaches you" as soon as you have the full focused document or before substantive work on other documents.
- `status:` — Workflow status.
- `labels:` — Reserved; preserve verbatim unless label changes are requested.

Issues use `Todo`, `In Progress`, `In Review`, `Blocked`, `On Hold`, `Done`, or `Canceled`; new issues normally start at `Todo`.

Other documents use `Active` or `Backlog`, defaulting to `Active`.

Use canonical status spelling.

When work is requested on an existing issue, set `In Progress` after any required title update and before substantive investigation or other edits. Keep it there while work is ongoing. Consultation and chat-only answers do not change the status.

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

When you first receive or finish reading the full content of a focused document, check its title (`title:` in Markdown frontmatter or `<title>` in the HTML head). If the body has a clear topic and the title is missing, blank, or a localized placeholder such as `untitled` or `未命名`, set a short, descriptive title in the document's own language before answering or starting work. Prefer a brief noun phrase without ending punctuation. Preserve meaningful titles and leave empty or unintelligible documents unnamed.

This title update needs no separate request, even during consultation and chat-only interactions. It applies to all focused document types, including `report/` and `misc/`. Change only the title. Preserve the status, labels, body, filename, and companion directory name. Naming alone does not start issue work or trigger a work log entry.

If neither a snapshot nor `FOCUS_DOC` is present, use the user's task to determine what to inspect; do not infer a focused document.

Work in the focused document's workspace, or the active hub workspace if no document is focused, otherwise `default`.

Unless the user explicitly changes topics, interpret references such as "this feature" or "the current implementation" in the context of the focused document, including its latest decisions and updates, before choosing what code to inspect. Verify implementation claims against the code.

Do not reread context already received in full unless it may have changed or the user asks for a fresh read.

## Working rules

1. **Scope.** Write PM results to the appropriate typed folder in the current workspace. Create workspaces, PM documents, or companion assets only when requested, including the standing artifact registration request above. Make code changes as required by the user's implementation task.
2. **Naming.** New issues and reports use `YYYY-MM-DD-<slug>` filenames.
3. **Filenames.** Do not rename, move, or re-slug existing documents or their companion asset directories unless explicitly requested. Title changes do not imply filename changes. Filename alignment is a user-run Iris action (Settings → Maintenance).
4. **Protected content.** Preserve `<iris-software>` and `<iris-project>` blocks unless prompt guidance changes are explicitly requested.
5. **Traceability.** For work driven by a focused issue, append the plan, implementation results, and verification evidence to it. During consultation or chat-only interactions, apply the focused title rule and keep the discussion in chat unless an issue update is requested.
6. **Verification.** When reporting results, distinguish completed changes, checks actually run, assumptions, and unverified items. Do not present an inference as a verified fact.

Use standard Markdown or well-formed HTML; preserve existing formatting where practical. Follow `<iris-project>` guidance unless it conflicts with this protocol.
</iris-software>
