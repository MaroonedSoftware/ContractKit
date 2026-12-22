---
'@contractkit/openapi-to-ck': patch
'@contractkit/cli': patch
---

`import-openapi` keeps every endpoint when two tags reduce to one filename, such as `User Accounts` and `user-accounts`, or any two tags with no ASCII letters. The later file replaced the earlier one; it is now numbered (`user-accounts-2.ck`).

`import-openapi` and `openapi-to-markdown` exit 1 with a message when the spec is missing, malformed or not an object. They reported success with no files.
