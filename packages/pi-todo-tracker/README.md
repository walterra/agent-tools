# @walterra/pi-todo-tracker

Todo tracker for the [pi coding agent](https://github.com/badlogic/pi-mono). The agent keeps its checklist in a tool instead of re-printing it every reply, and you get a live web board for all your projects and sessions.

- **Agent-managed list.** One tool, `todo_tracker`: add, split, check, drop, reopen, note. Items close only with evidence, and are never deleted or reordered.
- **Live web board.** One local page for every project, repo, worktree and tracker, updated as the agent works.
- **Two-way.** Tick, drop, comment or add items in the browser. A comment wakes an idle agent. Other clicks queue for its next turn.
- **Decisions.** The agent asks you to choose between options instead of burying the question in a reply. You answer in chat or on the board, and items waiting on the answer stay blocked until you do.
- **Shared across sessions.** Several pi sessions can bind to one tracker. Different sessions can keep separate trackers in the same directory.
- **Outside your repo.** Data lives in `~/.pi/agent/tracker/`, so nothing shows up in `git status` and nothing needs a `.gitignore` entry.

## Installation

```bash
pi install npm:@walterra/pi-todo-tracker
```

## Quick start

```text
/tt new my-task       create a tracker and bind this session to it
```

Ask the agent to plan its work, then open the board:

```text
/tt                   print the URL of this tracker's page
```

Binding is stored in the session, so `/resume` and `/reload` keep it. `/tt new` and `/tt use` also start (or reuse) the board server and print its URL; restoring a binding on `/resume` or `/reload` does not start it.

## Commands

`/todo-tracker` and its alias `/tt` take the same arguments.

| Command | What it does |
| --- | --- |
| `/tt` or `/tt open` | Start or reuse the web server, show this tracker's URL |
| `/tt new <name>` | Create a tracker and bind this session to it |
| `/tt use <name>` | Bind this session to an existing tracker. A name not found here binds to a unique match in another worktree of the same repo |
| `/tt use <worktree>/<name>` | Bind to a tracker in another worktree of the same repo, picked by directory name |
| `/tt list` | List this directory's trackers, with live sessions |
| `/tt where` | Show the directory holding this project's data |

Names are `a-z`, `0-9`, `-` and `_`, up to 48 characters. If another extension already uses `/tt`, pi suffixes the later one (`/tt:1`). `/todo-tracker` always works.

## Tool: `todo_tracker`

The tool has no tracker-name parameter. It always acts on the tracker bound to the session, which you choose with `/tt use` or `/tt new`.

| Op | Parameters | Rule |
| --- | --- | --- |
| `list` | | Show the tracker |
| `add` | `text`, `parent?` | `parent` nests under a top-level open item (one level only) |
| `split` | `id`, `texts` | Create children under an open top-level item |
| `check` | `id`, `evidence` | Evidence required. Blocked while the item has open children. |
| `drop` | `id`, `reason` | Reason required. Blocked while the item has open children. |
| `reopen` | `id` | Clears evidence and reason. Blocked if the parent is closed. |
| `note` | `id`, `text` | Append a note |

Decision ops, see [Decisions](#decisions):

| Op | Parameters | Rule |
| --- | --- | --- |
| `decide.ask` | `question`, `options`, `recommendation?`, `default?`, `blocks?` | At least 2 options with unique keys. `recommendation` and `default` must be option keys. `blocks` lists item ids. |
| `decide.resolve` | `decisionId`, `chosen`, `decidedBy`, `rationale?` | `chosen` is an option key or free text. `decidedBy` is `user`, `agent-assumed` or `default-applied`. |
| `decide.supersede` | `decisionId`, `question`, `options`, ... | Keeps the old decision as `superseded` and opens a replacement that inherits `blocks`. |
| `decide.withdraw` | `decisionId`, `reason` | Only for pending decisions. |
| `decide.list` | | Show the decisions |

An unbound session gets an error naming the existing trackers and the command to run. If the directory has no trackers yet, the first tool call creates one named `s-<session id>`.

## Decisions

A decision is its own record, not a checklist item. It has a question, options, an optional recommendation and default, and a list of items it blocks.

```text
d-1 [pending] scope of work? blocks #2
  A: verify only (default)
  B: verify and fix (recommended)
```

- **Lifecycle.** `pending` → `decided`, or `superseded` / `withdrawn`. History is kept: a decided outcome is final, and changing it means superseding it with a new decision.
- **Blocking.** `check` on an item listed in `blocks` fails while the decision is pending. The agent can still work on other items. It can pass `force` with a `reason`, which leaves a note on the item. A tick in the web board is never blocked, because you are the one deciding.
- **Two ways to answer.** In chat, tell the agent, which records it with `decide.resolve` (`decidedVia: chat`). On the board, pick an option or type a custom answer, optionally with a rationale (`decidedVia: web-ui`). A board answer is delivered to the agent right after the current tool calls and starts a turn if the agent is idle.
- **Who decided.** `decidedBy` separates your choice from `agent-assumed` and `default-applied`. Those two stay flagged as unconfirmed in the digest and on the board until you confirm or change them.

## What the agent sees

- **Rules.** A short block is appended to the system prompt on every run: use the tool instead of re-printing the list, `check` only with verified evidence, split partial work, ask with `decide.ask` instead of deciding for you, `(optional)` instead of deleting, finish requested work before replying, and a `next:` list only for unrequested follow-ups. The text is constant, so prompt caching is unaffected.
- **Digest.** The open items (children under their parents, at most 15 lines), pending decisions with their options, and unconfirmed assumptions go in as a hidden message, but only when they differ from the last digest still in the context. Compaction, `/resume` and branching therefore need no extra handling.
- **Events.** Browser actions arrive as `tracker <name>: user …` messages. Comments and decisions are delivered right after the current tool calls and start a turn if the agent is idle. Ticks, drops, reopens and new items wait for the next turn and never start one. Events that arrived while no session was bound are delivered on the next bind, without starting a turn.

### Branches that move between worktrees

A tracker stays in the folder of the worktree where it was created. When a branch moves to another worktree, bind its tracker by reference: `/tt use <worktree>/<name>`, or just `/tt use <name>` when only one other worktree has that name. Tab completion lists trackers recorded on your current branch first, then this directory's others, then `worktree/name` entries from sibling worktrees.

- Nothing is copied. Both worktrees read and write the same file, so there is one tracker and no divergence.
- The session remembers the reference, so `/resume` and `/reload` keep it. If the other worktree's tracker is gone, the session starts unbound and says so.
- The board shows the tracker under its home worktree. A session bound from another worktree appears as `<label> (from <worktree>)`.
- Only worktrees of the same repository are offered, and names and folders are validated, so a session cannot bind an arbitrary folder.

## The web board

The server listens on `127.0.0.1`, by default port 7331. If that port is taken it falls back to a free one and remembers it.

- **Index.** Repository → worktree → trackers, with progress and the labels of live sessions. The repository name comes from `origin`, the worktree title is the directory name (tagged `main checkout` for the one holding `.git`), and a badge shows its branch, kept current while a session is live. A tracker recorded on a different branch than its worktree's shows `on branch <name>`. Projects without a live session sit under "inactive". There is a filter box.
- **Tracker page.** Pending decisions sit above the list. Items they block show `blocked by d-N`. Click a checkbox to tick or reopen. Hover an item for `comment`, `drop` and `+child`. The box at the bottom adds an item. Items you add are marked `(user)`.
- **Live.** The page follows file changes, so edits from any session or from another browser tab show up without refresh.

**Upgrading.** Every pi process loads the extension once, so a long-lived session that became the leader keeps serving the page it started with, even after you update the package. The server records a protocol number in `server.json`. A session running a newer build shows `warning: board server runs older code ... /reload session <label> in <directory>` in its widget and in `/tt`. `/reload` that session (or end it) and a bound session starts the server again with the new code.

One server serves all projects. The first pi process that needs it becomes the leader. Other processes reuse its URL. If the leader's session ends, any session bound to a tracker starts the server again on the same port within about five seconds.

## Where data lives

```text
~/.pi/agent/tracker/
  server.json                         {pid, port} of the running server
  projects/--Users-me-dev-repo--/     one directory per working directory
    .project.json                     repo, branch, last seen

    my-task.json                      one file per tracker
    my-task.inbox.jsonl               browser events waiting for the agent
    .bindings.json                    live sessions per tracker
    .claims/                          one marker per delivered event
```

Directory names follow pi's session directory naming. Each working directory has its own set of trackers. Another worktree of the same repo can bind one by reference (see above). Moving or renaming a directory leaves its trackers under the old name.

### Schema versions

Tracker files carry a `schemaVersion`.

| Version | Content |
| --- | --- |
| 1 | Items only. Files from releases before 0.2.0 have no `schemaVersion` field and count as v1. |
| 2 | Adds `decisions` and `nextDecisionId`. |
| 3 | Adds the optional `branch` the tracker was created or last bound on. |

A v1 file is upgraded in memory when it is read, with no decisions. The file on disk changes only on the next write, which saves it as v3 with every existing field kept. Version 2 files migrate the same way, with no `branch` until the next bind. A file written by a newer version than the one installed is read-only: the tool and the board show it, but refuse to change it and ask you to update. Unknown fields are preserved on write. An older release that reads and rewrites a v2 file keeps the decisions, but does not enforce blocking. A release from before v3 treats a v3 file as read-only and asks you to update, so update every machine and session that shares the data root together.

| Environment variable | Effect |
| --- | --- |
| `PI_TRACKER_HOME` | Use another data root |
| `PI_TRACKER_PORT` | Preferred server port (`0` picks a free one) |

## Security model

The server is for you, on your machine.

- Binds to `127.0.0.1` only. Requests whose `Host` is not `127.0.0.1` or `localhost` get `403`, which stops DNS rebinding.
- Every change needs a random token, created when the server starts and embedded in the page, plus a local `Origin`. Request bodies are capped at 16 KB and text fields at 2000 characters.
- The browser names a project by its directory name, which must match the key pattern and exist under `projects/`. It never sends a path.
- The tool writes only inside that data root. Reads go through the same validated names.

Other local processes that can read the page can read the token. Do not run the server on a shared machine you do not trust.

## Limitations

- Two processes changing the same tracker within a few milliseconds can lose one update. Writes are atomic, so files are never corrupted.
- The `.claims/` marker files are never cleaned up.
- Developed and tested on macOS with Node 24. Linux and Windows are untested. Node 20 or newer is required.

## Development

```bash
pnpm --filter @walterra/pi-todo-tracker test
```

Tests use `node:test` with Node's built-in type stripping and a temporary data root. They start real servers on local ports, including a five-process leader election.

## License

MIT
