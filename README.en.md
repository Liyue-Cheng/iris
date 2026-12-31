<p align="center">
  <img src="build/icon.png" alt="Iris rainbow halo icon" width="128" height="128">
</p>

<h1 align="center">Iris</h1>

<p align="center">
  <a href="./README.md">简体中文</a> · English
</p>

<p align="center"><strong>An intent-centered development environment</strong></p>

<p align="center"><em>The intent was always there. Now you can see it.</em></p>

<p align="center">
  <a href="#quick-start">Quick start</a> · <a href="https://github.com/Liyue-Cheng/iris/releases">Downloads</a> · <a href="./.iris/">Iris development records</a> · <a href="./.iris/default/status/当前产品判断.md">Product decisions (Chinese)</a>
</p>

Iris gives each thing you want to accomplish a place of its own. A document records the intent, terminal sessions let you work on it, and you can see where everything stands. Picture Linear in your repository, with a set of terminals grouped by the work they belong to.

Bring the agent CLIs you already use, such as Claude Code or Codex. They run inside Iris. The background, decisions, and progress stay with the project, and you can continue reading and editing code in your usual editor.

> Current source version: `0.1.22`. Release packages target Windows x64 only. macOS packages are on hold pending testing on real hardware. See [GitHub Releases](https://github.com/Liyue-Cheng/iris/releases) for available downloads.

![Full Iris window with the introductory issue selected and Codex explaining the project in the terminal](docs/images/readme-overview-en.png)

## What you see when you open Iris

One engineer uses Iris to keep track of more than forty lines of work on an FPGA project. Some involve implementation, such as an instruction pipeline or a boot sequence. Others involve investigating timing margins, comparing a colleague’s IP core, settling a programming-model disagreement with another team, or preparing an architecture presentation.

Open any one of them and you can see why it started, what you found, which approaches you ruled out, and what remains open. Start an agent there and it gets the context for that issue. When you return a few days later, you can reopen the issue and continue from its findings.

## Intent is the unit of work

Some problems that take real ingenuity to solve with arithmetic become simple once you learn algebra. Remember the first line you’d write for a word problem?

**Let *x* be the number we’re looking for.**

The unknown was there all along. Once you give it a name, you can work with it before you know its value. As you read each condition, you can write down how *x* relates to the other quantities. You don’t have to work out the whole solution in advance.

Software development has its own version of *x*.

You open a dozen files, talk to two agents, run a few experiments, and rule out three approaches. What ties all that work together? You had something you wanted to accomplish. That’s what we call an **intent**.

An IDE organizes your work around files. Tools like Claude Code organize it around sessions. You’re often the one keeping track of how they all fit together.

**You can reopen yesterday’s files. You can reopen yesterday’s conversations. Why can’t you open the thing you were working on?**

In Iris, you can.

An **issue** gives each intent a place of its own. It can start with a single line like “Compare the two IP cores.” If you’re unsure what to measure, start a session from that issue and talk it through with an agent. Even before the results are in, you can link to the comparison from the issue for your architecture review.

You can set the work aside, pick it up with a different agent, rethink your approach, or even change the goal. You’ll still find it in the same place.

| | Working from files | Working from a chat | Working from an Iris issue |
| --- | --- | --- | --- |
| Where to start | Open the relevant code | Explain the task in a conversation | Open the issue with its background |
| Where the intent lives | Notes, comments, and your own memory | Interleaved with messages | A document you can revise as you learn |
| How to resume | Reconstruct the reasoning from the code and diff | Find the right conversation and relevant messages | Read the issue and pick up from the last finding |
| How to review | Compile the goal, changes, and evidence | Piece together replies and diffs across sessions | Compare the result with the goal and evidence in one place |
| How to switch agents | Supply the context yourself | Extract what the next tool needs | Start the next agent from the same issue |

As agents take on more implementation, more of the developer’s day goes into expressing intent, retaining constraints, examining evidence, and deciding what to do next.

## Recording an intent and acting on it

A document records what you want, why it matters, what you already know, and what needs investigation. A terminal gives you and an agent somewhere to ask questions, try an implementation, and test it. Read the document to decide the next step. Write the findings back so the next session has something to build on.

A session can have a rich working context of its own. Its conclusions can outlive it. You can end the session, come back with a different agent, and still find the work in the same place.

![Launching Codex from an issue, asking about the project, and reading its answer](docs/images/readme-focused-session-en.gif)

*In this recording, the session-start hook passes the “Getting to know Iris” issue to Codex, including excerpts from the README and source code. The recording shows the interactive Codex terminal with the wait edited out.*

### Four kinds of documents

| Type | What it records |
| --- | --- |
| `issue` | An intent and its working history, including decisions and open questions |
| `status` | How the system works today, revised when that changes |
| `report` | A review, investigation, or conclusion at a particular point in time |
| `misc` | Scratch notes and drafts |

The distinction matters when you come back later. Last year’s review can be an accurate account of what you found then. A reader looking for the current behavior should be able to turn to a status document instead.

### Connect related work in ordinary language

An issue might ask you to prepare a design report for module B. Link the implementation issue to establish what is already built, name another report as the example to follow, specify an output directory, and link the review that ruled out an earlier proposal. Mention another repository if its experience is relevant. The sentences explain what each relationship means.

An investigation can remain useful long after the active work pauses. Leave its findings in the issue and refer to them the next time a related question comes up.

## Human review has a place

Return to the issue to compare what happened with the original goal and constraints. A passing test, a quiet terminal, and an agent’s completion message each tell you something different. The issue is where you decide whether the work meets the intent.

Write outstanding review items as Markdown checkboxes in an active issue. The workspace’s **Todo** panel collects the unchecked items. Checking one there updates the source document. Session indicators show which terminals are producing output, which are quiet, and which have exited. Together these let you leave one investigation to work on another and know where to come back.

![Quick Access expanded to show the src directory beside open tasks grouped by issue](docs/images/readme-todo-en.png)

## Change agents and keep the work

One agent can investigate an issue and another can implement or review the result. Both can start from the same record. The author’s team put this to use when it changed AI providers. The new tool could start the next day from what the previous sessions had written in the project.

## Which parts belong in code?

An agent can follow project instructions written in ordinary language. For example, a team can ask for a plan before cross-module changes, separate worktrees for parallel experiments, or an independent review in a fresh session. Changing the practice takes an edit to the instructions. The same applies to the shape of a record. A few sentences can grow into a table of findings, a diagram, or an HTML report.

These practices depend on the agent following instructions and a person reviewing the result. Iris provides controls for frequent actions such as launching a session or checking a review item. It enforces boundaries in code where correctness depends on them, including detecting conflicting writes and keeping sessions attached to the right project.

## Iris is developed with Iris

The repository’s [`.iris/` directory](./.iris/) contains the actual development records. More than 250 issues trace implementations, investigations, and ideas that were later reconsidered. The status documents describe current behavior, and dated reports preserve earlier findings.

## Quick start

1. Download a build from [GitHub Releases](https://github.com/Liyue-Cheng/iris/releases). Windows 10/11 x64 has a setup executable and a portable executable. The Windows builds are unsigned. macOS packages are on hold pending testing on real hardware; source builds remain experimental. There is no Linux installer.
2. Open Iris, choose **Open Project Folder**, and select a local repository. For a new project, choose **Initialize Iris Protocol**. Iris creates the document folders and writes instructions for agents in `AGENTS.md`.
3. To use an agent, install its CLI, sign in as needed, and check its command under **Settings → Agent Launchers**. You can also use a plain terminal. The Git panel requires Git on your `PATH`.
4. Create an issue and write a few sentences about what you want to accomplish.
5. Start an agent from that issue’s session pane and give it an instruction. A configured session-start hook can supply the document directly.
6. Review the changes and the evidence in the issue, record anything that still needs a decision, then commit the result with Git.

## How agents work with the repository

The path of an Iris document has the form `.iris/<workspace>/<type>/<sections...>/<document>`. The default workspace is `.iris/default/`. Other workspaces are its peers. A folder beneath a type is a section of that type.

```text
.iris/
  settings.json
  default/
    quick-access.txt
    issue/
      2026-08-08-fix-auth.md
      2026-08-08-fix-auth.assets/
      packaging/
    status/
    report/
    misc/
  spike-new-parser/
    status/
    issue/
    report/
```

Markdown frontmatter supports a display title and a workflow status:

```markdown
---
title: Harden session replay
status: In Progress
---
```

Issue statuses are `Todo`, `In Progress`, `In Review`, `Blocked`, `On Hold`, `Done`, and `Canceled`. Other document types use `Active` and `Backlog`. Iris preserves unrecognized status text. The `labels` field is reserved.

**Resources & Artifacts.** Files and subfolders in `<name>.assets/` belong to their document and go to the trash with it. Import a folder to copy its tree. Use `<name>.assets/artifacts.txt` to register a result for review. Results may be local previews, other Iris documents or files and folders outside `.iris/`. Linking never transfers ownership. Keep independent deliverables outside `.iris/`.

![Resources and Artifacts showing the project tour, both READMEs, and the source directory](docs/images/readme-assets-en.png)

**Quick Access.** Pin frequently used files and directories in each workspace’s `quick-access.txt`. Both lists use one path per line from the project root (e.g. `dist/app.zip`), or an absolute path for outside targets. Blank lines and whole-line `#` comments are allowed. In Markdown and HTML, keep using paths relative to the document. For `.iris/default/issue/build.md` the same file is `../../../dist/app.zip`.

When upgrading an older project, resolve `external.txt` entries from the workspace and `links.txt` entries from the owning document’s directory first. Rewrite pins into `quick-access.txt` and review results into `artifacts.txt` using the new rules. Keep occasional references in the document. Review missing or ambiguous targets before retiring the old lists. Iris only reads the new names and never guesses a second base directory.

Drag a document to another section or workspace of the same type. Review changed references before applying. Cross-workspace moves always show a preview. Use Iris to move documents when possible. Moving files outside Iris may leave broken references.

Project instructions are stored in `.iris/settings.json` and synchronized from Settings to the managed blocks in agent entry files such as `AGENTS.md`. Iris reports conflicts if those blocks have been edited externally.

## Desktop application

**Navigation and editing.** The left pane groups work by workspace, type, and section. It provides search, sorting, session indicators, and access to Todo, Git, and the file tree. The middle pane shows a collection or an individual document. Markdown documents have a visual editor and a source view, with support for GFM, LaTeX, Mermaid, code highlighting, and images.

![Active issues grouped by status with the selected issue open alongside the list](docs/images/readme-issue-panel-en.png)

<details>
<summary>See the Markdown formatting toolbar, table, and checklist</summary>

![A heading selected in the visual editor with formatting and link controls above it](docs/images/readme-editor-en.png)

</details>

**Sessions and context.** The right pane hosts real local terminals. A document or workspace can have several sessions. Document launches receive a project-relative `FOCUS_DOC` path. A workspace launch receives `IRIS_WORKSPACE_PATH` and has no focused document. With your approval, Iris can configure session-start hooks for Claude Code, Codex, Antigravity CLI, Qwen Code, and Cursor CLI. A focused document larger than 32 KiB is passed by path. Other launchers can use the environment and project instructions.

The default launchers include Claude Code, Codex, Antigravity (`agy`), DeepSeek Harness, and a plain terminal. DeepSeek Harness uses `dsh --profile tui` and needs a configured `tui` profile. You can edit the launchers. Terminals survive view switches and renderer reloads. Replacing the project in their window, closing that window, or exiting Iris ends its PTY processes. If an open document is deleted externally, its running terminal moves under the workspace with a warning.

![Switching between Codex and a shell attached to the same issue](docs/images/readme-sessions-en.png)

**Toolbar commands.** Add a preview server to the toolbar, choose the Iris terminal, and select **Stop and restart**. Click the same button again to see which command will stop. In this demo, choosing **Run once** each time starts the server on a new port.

![Starting a local preview server, checking the confirmation dialog, and restarting it from the toolbar](docs/images/readme-restart-en.gif)

**External changes.** Iris watches the project’s document files. The editor checks for external edits before saving. Document writes are coordinated by resource and scoped to their project. A late event from the previous project does not update the current one. Unsaved drafts can be lost in a crash.

**Git.** The panel shows status, local branches, and ahead/behind counts when Git provides them. You can stage, unstage, commit, and switch local branches. Use your usual Git tools for fetch, pull, push, diff editing, and conflict resolution.

**Experimental Iris Agent.** Disabled by default. Configure a model provider, API key, and model to try streaming conversations, image attachments, file operations, managed terminals, subtasks, MCP tools, context compaction, and local session history and recovery.

### Application updates

Check for stable releases and read the release notes in **Settings → About**. By default Iris checks after startup and every six hours. You choose when to download. In the Windows installer build, download the update and choose **Quit and install**. Iris saves the documents in all windows and asks about running sessions first. For Windows portable builds, download the matching package from [Releases](https://github.com/Liyue-Cheng/iris/releases), quit Iris, and replace the old copy. macOS packages are on hold. On macOS and Linux, rebuild from the corresponding source version.

## Data, privacy, and project status

Iris is in the `0.x` series. Interactions and repository conventions can change. Report bugs or discuss designs in [GitHub Issues](https://github.com/Liyue-Cheng/iris/issues).

Project records are ordinary local files. Iris has no hosted model service, subscription, account requirement, cloud sync, or telemetry. Machine settings live in `~/.iris/` (`~/.iris-dev/` for development builds). Uninstalling Iris leaves the settings and the project’s records in place. External CLIs handle their own credentials and billing. The optional Iris Agent stores provider API keys in plaintext in local configuration and sends requests and relevant context to the provider you configure.

## Build from source

Use Node.js 22 LTS (22.19 or later in that line), or Node.js 24 or later, and an environment that can run Electron and node-pty. CI uses Node 24. Build Windows packages on Windows.

```powershell
npm ci
npm run dev
```

```powershell
npm test
npm run typecheck
npm run verify
```

```powershell
npm run build
npm run smoke
npm run dist
```

Windows packages are written to `dist/release/<version>/`. After changing dependencies, run `npm run licenses:generate` and review the third-party notices. Packaging checks that the notices are current.

The Electron main process in `src/main/` owns scanning, file watching, PTYs, assets, Git, and persistence. The preload bridge is in `src/preload/`. The React renderer, document editor, terminal views, and FrontCPU instructions are in `src/renderer/`. Shared types, IPC channels, and status definitions are in `src/shared/`. See [development and build notes (Chinese)](./.iris/default/status/开发与构建.md) for source entry points and the [archive index (Chinese)](./legacy/README.md) for the original designs.

## License

[MIT](./LICENSE) © 2026 程璃月
