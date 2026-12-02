---
"@walterra/pi-todo-tracker": minor
---

Add decisions: the agent asks the user to choose between options with `decide.ask`, the user answers in chat or on the web board, and items listed in `blocks` cannot be checked until the decision is resolved. Tracker files now carry a `schemaVersion`; existing files are upgraded in memory on read and saved as v2 on the next write, and files from a newer schema are read-only.
