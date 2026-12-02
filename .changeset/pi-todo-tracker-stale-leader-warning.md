---
"@walterra/pi-todo-tracker": patch
---

Warn when the running board server is older than the session's build. The server records a protocol number and version in `server.json`; sessions show `warning: board server runs older code ... /reload session <label> in <directory>` in the widget and in `/tt`.
