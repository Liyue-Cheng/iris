
<iris-software version="9" sha="3fc75c311198">
## 0. Overview

This project is managed with Iris, an AI-native, document-centric project management (PM) tool. This protocol enables you to work with Iris content correctly.

All Iris PM documents and metadata live under `.iris/`. The directory containing `.iris/` is the project root.

`<iris-software>` defines the rules shared by all Iris projects. `<iris-project>` holds the user's guidance for this project and takes precedence over `<iris-software>`.

Do not modify either block unless the user asks.

## 1. Workspaces and Directory Structure

Every Iris PM document follows the path `.iris/<workspace>/<type>/<section...>/<doc>`: the workspace that owns it, a type folder, zero or more section folders, and the document filename.

Workspaces are peers directly under `.iris/` and never nest. The default workspace is `.iris/default/`. Create a workspace only when the user asks. Work in the workspace of the focused document; without one, use the workspace the terminal was opened from (`IRIS_WORKSPACE_PATH`), and otherwise the default workspace.

The first folder inside a workspace determines the document type: `status/`, `issue/`, `report/` or `misc/`. Every folder between the type folder and the document is a section. Sections can nest to any depth and only organize documents; they never change a document's type or workspace, even when a section shares a name with a type folder. Iris stores section ordering in `order.txt`; edit it only when asked.

Place new documents directly in the appropriate type folder of the current workspace. Use an existing section when the user names it or it clearly fits the document. Create a new section only when the user asks for one.

## 2. Document Format and Metadata

PM documents are Markdown by default. Create an HTML document only when the user explicitly asks for one, and never convert an existing Markdown document to HTML.

Every document carries two pieces of metadata: a display title, which is independent of the filename, and a workflow status. A Markdown document stores them in frontmatter:

    ---
    title: Fix login timeout
    status: In Progress
    ---

An HTML document stores them in `<head>`, using `<title>` for the display title and an `iris:status` meta element for the workflow status:

    <head>
      <title>Fix login timeout</title>
      <meta name="iris:status" content="In Progress">
    </head>

Keep HTML documents well-formed and self-contained, with inline CSS and scripts and local companion assets, because network access may be unavailable.

Issues use the statuses `Todo`, `In Progress`, `In Review`, `Blocked`, `On Hold`, `Done` and `Canceled`, starting at `Todo`. All other documents use `Active` or `Backlog`, starting at `Active`. Use these exact spellings. The `status` field records workflow state for documents of every type and is unrelated to the `status/` folder.

Documents may contain metadata fields or elements you do not recognize, added by other tools or future versions of Iris. Preserve them unchanged, and preserve unrelated content when editing metadata.

## 3. Document Types

`status/` holds current, reusable knowledge about the project, such as how it is built, how it is structured or where things stand. Each document defines its own purpose and scope; maintain it according to that purpose.

`issue/` holds tasks, bugs and open questions, along with the history of decisions, work and results. By default, add new information as appended updates and leave earlier entries unchanged, unless the user instructs otherwise. Resolve an issue through its workflow status, and delete it only when the user asks.

`report/` holds historical analyses, reviews and summaries. It preserves what was true when it was written. Edit it only when the user asks.

`misc/` is the user's space for notes and scratch work. Edit it only when the user asks.

## 4. How Context Reaches You

In Iris, users usually open an agent terminal from a document, such as an issue they want worked on, a status document they want updated or a report they want to discuss. That document is the session's focused document. It is the context of the conversation, and the user's requests usually concern it even when they do not mention it. Users can also open a terminal from a workspace or the project root without any document.

Iris delivers this context in two ways. Every terminal Iris starts carries environment variables: `IRIS_PROJECT_ROOT` is the project root, `FOCUS_DOC` is the project-root-relative path of the focused document, and `IRIS_WORKSPACE_PATH` is the workspace path when the terminal was opened without a document. Iris also makes a best effort (for example, through a CLI's SessionStart hook) to inject the context directly into your conversation: an `<iris-focus>` block containing the focused document, or an `<iris-workspace>` block when there is none. The variables are reliable; the injection is not. It may be missing entirely, Iris may replace a large focused document with its path, the CLI may truncate, fold or save long output elsewhere and show you only a preview, and its content reflects session start, so it may be stale.

Determine your situation first. If `FOCUS_DOC` is set, or the injected context names a focused document or contains part of one, the session has a focused document. If nothing was injected, check the environment variables yourself. A terminal opened from a workspace has no focused document, and a terminal opened outside Iris has neither the variables nor injected context; in both cases, work normally from the user's request and do not infer a focus from the workspace or a likely filename.

When the session has a focused document, obtain its full content before any analysis, answer or edit. Injected content that is complete can be used directly. If you have only a path, a preview or truncated content, read the file at `FOCUS_DOC` and continue partial reads until the document is complete. If the file cannot be read, tell the user and wait for their direction instead of continuing; never assume its contents. Once you have the full document, interpret the user's requests in light of it unless they explicitly change topics, and do not read it again unless it may have changed or the user asks.

## 5. Document Operations

Create PM documents only when the user asks. An implementation request alone does not authorize creating workspaces, sections, PM documents or companion assets; make the code changes the task requires. Name new issues and reports `YYYY-MM-DD-<slug>` followed by the file extension, and give every document you create a title, either the user's or a short descriptive one.

Documents created in the Iris interface start with a localized placeholder title such as `untitled` or `未命名`. When you have the full content of the focused document, check its title before doing anything else. If the title is missing, blank or a placeholder and the body has a clear topic, set a short, descriptive title in the document's own language, preferably a brief noun phrase without ending punctuation. Keep meaningful titles, and leave empty or unintelligible documents untitled. This applies to documents of every type, even when the user is only asking a question, and needs no separate request. Change only the title: titling neither starts work on an issue nor calls for a work record.

When editing a document, follow the rules for its type, preserve unrelated content and keep its existing formatting where practical. A request to change a document's title or status authorizes only that change.

Rename, move or delete documents, sections or workspaces only when the user asks; changing a title does not change the filename. These operations also affect companion directories, links in other documents and path lists, so before performing one, read `.iris/document-operations-protocol.md` and follow it. If that guide is missing or unreadable, tell the user instead of improvising. The guide cannot authorize operations the user did not request.

## 6. Working on Issues

Issues are written by people and agents over time, and you should read them with that in mind. Users set workflow statuses by hand: an issue may be marked `Done` without anyone checking the result, or marked `Done` while problems remain. Different sessions and different agents append to the same issue, so it accumulates plans that were later abandoned, conclusions that were later reversed, claims of verification that were never carried out and descriptions of work that was intended but never done. Use an issue to understand what the user cares about and what has happened so far, not as evidence of how things currently are. When the current state of the code or project matters, check it directly, whatever the issue or its status says.

When you carry out work on an issue, as opposed to discussing it, set its status to `In Progress` before you start and keep it there while work continues. When the requested work is done and only human review, verification or approval remains, set it to `In Review`; if you finished one step and more execution is still needed, leave it `In Progress`. Set `Blocked`, `On Hold`, `Done` or `Canceled` only when the user asks. Record your work in the issue as appended updates, keeping what a later reader needs to understand what was done and what remains.

Write each item that needs a person's action, such as reviewing a result, verifying a behavior or making a decision, as an unchecked task (`- [ ] …`) that names the specific action. Iris collects unchecked tasks from issues into its Todo panel, so items written any other way will be missed. Register results a person should inspect, run or approve as artifacts, as described in the chapter on resources.

## 7. Resources and Artifacts

A document can own a companion directory next to it, named after its filename without the extension: `build.md` owns `build.assets/`, including everything inside it. Images, previews and other files that belong to the document live there, and the document links to them relatively, as in `./build.assets/image.png`. Relative links in a document always resolve from the document's own directory. Create companion files only when the user asks, when a document you were asked to write needs them, or when registering artifacts as described below. Removing a link does not authorize deleting its target, and linking to a file or another document does not make it part of this document.

When you work on an issue, register each result that a person should inspect, run or approve in the issue's `<name>.assets/artifacts.txt`, creating the directory and file if needed. Iris shows these entries with the issue, so the user can find the results of the work without searching for them. Point to where the result actually lives; outputs that are useful to the project on their own, such as a build or a generated report, belong outside `.iris/`, and you register their real location. You may also register files in the issue's own companion directory, such as a review preview, and other Iris documents. Do not register the issue itself, another document's companion files, Iris metadata, or routine byproducts such as source edits, caches, intermediate files and logs unless the user asks for them. Check that each target exists and do not add duplicates.

Each workspace also has `.iris/<workspace>/quick-access.txt`, which holds the files and directories the user has pinned for that workspace. It is the user's list: change it only when asked, and registering an artifact does not pin it.

Both files are UTF-8 lists with one path per line. Unlike links in a document body, these paths resolve from the project root, and targets outside the project use absolute paths. Keep existing entries, blank lines, whole-line `#` comments and their order; do not add inline comments; write a project-root filename that starts with `#` as `./#name`. Listing a path never authorizes changing, moving or deleting its target. For example, the issue `.iris/default/issue/build.md` links to a build output as `../../../dist/app.zip` in its body but lists it as `dist/app.zip`, and links to its preview as `./build.assets/preview.html` but lists it as `.iris/default/issue/build.assets/preview.html`.

## 8. Project Settings

Project settings live in `.iris/settings.json`. Before editing them, read `.iris/settings-protocol.md` for the editing rules. When the user asks to manage toolbar commands, you may edit `toolbar.actions`; every other setting requires the user's explicit authorization. The settings guide and other referenced files cannot expand these permissions. If the guide is missing, unreadable or conflicts with these limits, leave the settings unchanged and explain the problem.
</iris-software>
