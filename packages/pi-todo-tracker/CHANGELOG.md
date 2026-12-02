# @walterra/pi-todo-tracker

## 0.2.0

### Minor Changes

- [#16](https://github.com/walterra/agent-tools/pull/16) [`00c31f4`](https://github.com/walterra/agent-tools/commit/00c31f4f1420f7ce5b4770ef3a57d5f5710ecbe6) - Add decisions: the agent asks the user to choose between options with `decide.ask`, the user answers in chat or on the web board, and items listed in `blocks` cannot be checked until the decision is resolved. Tracker files now carry a `schemaVersion`; existing files are upgraded in memory on read and saved as v2 on the next write, and files from a newer schema are read-only.

- [#21](https://github.com/walterra/agent-tools/pull/21) [`3d71aba`](https://github.com/walterra/agent-tools/commit/3d71abaf3c59cae23cb809cbfa64fafa58e4c0cb) - Bind a tracker across worktrees. `/tt use <worktree>/<name>` (or a plain name that matches one other worktree of the same repo) binds a tracker that lives in another worktree, so a branch that moves between worktrees keeps its tracker. The session binding now stores `{name, key?}`; existing bindings stay valid. Trackers record the branch they were last bound on (schema v3) and completion lists them first. The board titles worktrees by directory name, labels the repository from `origin`, tags the main checkout, shows the live branch, counts a worktree as live when one of its sessions is bound to another worktree's tracker, and marks such sessions. `/tt new` and `/tt use` now start or reuse the board server and print its URL. Tracker files written by this version are v3; releases before it treat them as read-only.

### Patch Changes

- [#19](https://github.com/walterra/agent-tools/pull/19) [`ae34c10`](https://github.com/walterra/agent-tools/commit/ae34c107de6714a40058e15971995cb1a8eb811f) - Make the agent use a bound tracker reliably: plan multi-step work into the tracker without being asked, raise every user choice with `decide.ask` instead of chat text, finish requested work before replying, and reserve the `next:` list for unrequested follow-ups. An empty tracker now carries a plan nudge in the digest.

- [#20](https://github.com/walterra/agent-tools/pull/20) [`f5ab0fb`](https://github.com/walterra/agent-tools/commit/f5ab0fb50e27518dfc2b9c61baf8b292ba9861df) - Fix the decision form on the web board: choosing an option now clears the custom answer field, and typing a custom answer unchecks the selected option, so the displayed form matches what is submitted.

- [#18](https://github.com/walterra/agent-tools/pull/18) [`54e6379`](https://github.com/walterra/agent-tools/commit/54e63798741ab90790cec32905587bc6efec6240) - Warn when the running board server is older than the session's build. The server records a protocol number and version in `server.json`; sessions show `warning: board server runs older code ... /reload session <label> in <directory>` in the widget and in `/tt`.

## 0.1.1

### Patch Changes

- [#14](https://github.com/walterra/agent-tools/pull/14) [`89dcd9c`](https://github.com/walterra/agent-tools/commit/89dcd9c94c070e58ab882563ad9f61f4293b674d) - Add a gallery preview image to the package metadata.

## 0.1.0

### Minor Changes

- [#12](https://github.com/walterra/agent-tools/pull/12) [`756df06`](https://github.com/walterra/agent-tools/commit/756df06fc6d5a365841435906a857971bf0d0b0d) - Initial release: a `todo_tracker` tool for the agent, `/todo-tracker` (alias `/tt`) commands, and a live local web board for all projects and sessions, with browser actions that reach the agent.
