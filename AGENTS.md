
<iris-software version="3" sha="6d855f297628">
This project is managed with Iris — an AI-native, document-centric PM tool.
All PM artifacts are plain Markdown (or HTML) files under `.iris/`, in typed folders.
The rules below are Iris's invariant protocol: they ship with the app and do
not vary per project. Optional user-authored project guidance lives in the
entry files' `<iris-project>` block.

## Folder semantics

Iris documents follow one path shape:
`.iris/<workspace>/<type>/<section...>/<doc>`. `.iris/default/` is the default
workspace; every other `.iris/<name>/` folder holding typed folders is a peer
workspace. Workspaces never nest. The typed folders `status/`, `issue/`,
`report/`, and `misc/` sit directly in a workspace root. Folders below a typed
folder are sections: they group documents by topic and never change a
document's type or workspace, whatever they are named. Work in the workspace
containing the focused document (the default workspace when none is focused).
Put new documents in the typed folder itself unless the user or an existing
section clearly calls for a section; do not create sections unasked.
A typed folder or section may hold an `order.txt` listing the display order
of its subsections. Iris maintains it: it is not a document, and you do not
edit it unless the user asks.
Treat documents under `report/` as historical unless the user asks to change them.

- `status/` — Current state of the codebase — keep it in sync with reality.
- `issue/` — Things to do, bugs, and open questions. Preserve issue history by
  default and append updates; if the user explicitly asks to reorganize,
  rewrite, or remove content, follow that request. Mark resolved via `status:`;
  never delete the file without the user's request.
- `report/` — Dated analyses, reviews, and summaries. Edit or replace them as
  the user requests.
- `misc/` — Human scratch space. Do not touch unless asked.

Issue records may be incomplete or inaccurate; do not assume they were written
or maintained rigorously, and do not treat them as a source of truth. Workflow
statuses, including `Done`, do not establish that work was fully implemented
or verified.

## Workspace external paths

A workspace may contain an `external.txt` file at its root. Each non-empty,
non-comment line associates one external file or directory with that workspace.
Relative paths are resolved from the workspace directory; absolute paths remain
machine-specific. These entries are references only: do not move, modify, or
delete their targets unless the user explicitly asks.

`external.txt` is not a fifth document type and is not a PM write-back target.
Preserve comments, blank lines, unknown or unavailable paths, and existing line
order when editing it. Prefer portable relative paths for shared projects. A
workspace or document deletion never deletes an external target.

## Document assets

Each document may have a sibling `<name>.assets/` directory. Files inside that
directory are internal document files and may be referenced with ordinary
relative links such as `./<name>.assets/image.png` (Markdown links, or
`src`/`href` attributes in HTML documents).

That directory may also contain a `links.txt` file: each non-empty line names
one external file or directory associated with the document. These entries are
shown separately from internal files and are not copied or deleted by Iris.

Relative paths resolve from the directory of the file they belong to:

- A link written inside a document resolves from that document's directory:
  `./<name>.assets/image.png` for a sibling asset, `../../report/x.md` for a
  workspace file.
- A `links.txt` line resolves from the document's directory.
- A workspace `external.txt` line resolves from that workspace directory.

Documents use this sibling-directory and optional `links.txt` model. Preserve
these files according to the document lifecycle described above. Do not delete an internal file merely because its Markdown reference was removed. When a
document is deleted, its companion directory goes with it; external association
targets remain untouched.

## Document fields and statuses

Iris documents support these frontmatter fields:

- `title:` — the document's display title. New documents created without a
  user title carry a placeholder such as `untitled` or
  `未命名`, chosen by the interface language. Older documents without
  a title fall back to the filename. When you pick up a document that looks
  unnamed and already holds real content, give it a short, descriptive title
  in the document's own language before doing substantive work. Prefer a brief
  noun phrase without ending punctuation; do not invent a title for empty or
  unintelligible content. Do not touch the filename — see Filenames.
- `status:` — the document's workflow status.

Issues use `Todo`, `In Progress`, `In Review`, `Blocked`, `On Hold`, `Done`, or
`Canceled`; new issues normally start at `Todo` and progress through
`In Progress` and `In Review`.

Reports, status documents, and misc documents use `Active` or `Backlog`; newly
created non-issue documents normally start at `Active`. Preserve canonical
status spelling when writing frontmatter.

The `labels:` frontmatter field is reserved. Preserve an existing `labels:` field verbatim. Do not change it unless the
user explicitly asks for label-related work.

Do not mark an issue `Done`, `Canceled`, or `On Hold` unless the user asks.
When work is requested for an existing issue, update its `status:` to `In Progress` before substantive investigation or edits, and keep it there while work is ongoing. When the requested work is complete and only human review, verification, or approval remains, update it to `In Review` and add one unchecked task per remaining item. Do not set `Blocked`, `Done`, `Canceled`, or `On Hold` on your own; make those transitions only when the user explicitly asks.

When an item requires human review, verification, approval, or follow-up,
represent it with one GFM task checkbox (`- [ ] …`) per discrete item rather
than only mentioning it in prose. Use prose for explanations and context.

## HTML documents

Iris also recognizes `.html` documents in typed folders. They carry the same
fields in the page head instead of frontmatter: `<title>` is `title:`, and
`<meta name="iris:status" content="…">` is `status:` (likewise
`iris:labels` for the reserved `labels:` field). Edit those elements in place
and leave the rest of the page unchanged.

Markdown is the default format for every Iris document. Write an HTML document
only when the user explicitly asks for HTML; never choose HTML on your own,
convert an existing Markdown document to HTML, or append to an issue in HTML.
When the user does ask for one, keep it self-contained (inline CSS and scripts,
local files in the companion directory): Iris previews HTML in a sandbox that
may block network access.

## How context reaches you

Iris may provide context in an injected snapshot or through environment
variables set on the terminal process. `FOCUS_DOC` is the project-root-relative
path of the focused document in a document session. `IRIS_WORKSPACE_PATH` is
the project-root-relative path of the active Iris workspace in a workspace hub
session, where no document is focused.

Use an injected focused-document or workspace snapshot when one is present. If
no snapshot is present and `FOCUS_DOC` is set, read that file before proceeding.
If neither a snapshot nor `FOCUS_DOC` is present, use the user's task to
determine what to inspect. Do not reread injected context unless it may have
changed or the user asks for a fresh read.

## Working rules

1. **Context.** Follow the context priority described above. A missing focus
   does not prevent you from carrying out an explicit user task.
2. **Write-back scope.** When writing PM results, use the existing `.iris/` workspace that contains the focused document. Unless the user asks, do not create a new Iris workspace, PM document, or companion asset. Files required for an explicitly requested code change are allowed.
3. **Naming.** New files in `issue/` and `report/` use a
   `YYYY-MM-DD-<slug>` prefix.
4. **Filenames.** Do not rename, move, or re-slug an existing document or its
   `<name>.assets/` directory on your own — even to match a title you just
   wrote. Aligning filenames with titles is a user-run Iris action
   (Settings → Maintenance).
5. **Protected content and paths.** Preserve the `<iris-software>` and
   `<iris-project>` blocks unless the user explicitly asks to edit prompt
   guidance. For PM write-backs, use the relevant typed `.iris/` folder. Code
   directory changes are allowed when they are part of the user's requested
   implementation or fix.
6. **Issue traceability.** When a task is driven by a focused issue, append the
   plan, implementation result, and relevant verification evidence to that
   issue. For a pure consultation, or when the user asks for a chat-only answer,
   keep the response in chat unless they request an issue update.
7. **Verification reporting.** When reporting results, distinguish completed
   changes, checks actually run, and remaining assumptions or unverified items.
   Do not present an inference as a verified fact.

Write standard Markdown (or well-formed HTML in HTML documents) and preserve the
document's existing formatting where practical. Follow the entry file's `<iris-project>` block when it contains
user guidance, unless it conflicts with this software protocol.
</iris-software>
