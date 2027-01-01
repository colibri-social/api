---
"@colibri-social/bridge-core": patch
"@colibri-social/bridge-discord": patch
---

Fixes history imports that stopped at a code block with an overlong language, and messages that never reached Discord because a file was over its upload limit. Such files are now named in the message with a link that works for a limited time
