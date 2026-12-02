---
"@walterra/pi-todo-tracker": patch
---

Make the agent use a bound tracker reliably: plan multi-step work into the tracker without being asked, raise every user choice with `decide.ask` instead of chat text, finish requested work before replying, and reserve the `next:` list for unrequested follow-ups. An empty tracker now carries a plan nudge in the digest.
