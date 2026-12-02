---
"@walterra/pi-todo-tracker": minor
---

Bind a tracker across worktrees. `/tt use <worktree>/<name>` (or a plain name that matches one other worktree of the same repo) binds a tracker that lives in another worktree, so a branch that moves between worktrees keeps its tracker. The session binding now stores `{name, key?}`; existing bindings stay valid. Trackers record the branch they were last bound on (schema v3) and completion lists them first. The board titles worktrees by directory name, labels the repository from `origin`, tags the main checkout, shows the live branch, counts a worktree as live when one of its sessions is bound to another worktree's tracker, and marks such sessions. `/tt new` and `/tt use` now start or reuse the board server and print its URL. Tracker files written by this version are v3; releases before it treat them as read-only.
