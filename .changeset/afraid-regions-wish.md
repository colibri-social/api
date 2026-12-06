---
"@colibri-social/appview": patch
---

Moving an account's data to its own provider no longer stalls on channels from deleted Spaces. The AppView marks those channels as moved, drops the deleted Space, and the move finishes.
