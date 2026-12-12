---
"@colibri-social/appview": patch
"@colibri-social/lexicons": patch
---

Signing in to your own account for a Space now returns you to Colibri right away. Colibri finishes setting up the Space in the background, and `getHostAuthorization` reports `signedIn` meanwhile. A setup that hasn't finished after five minutes reads as failed.
