---
'@contractkit/plugin-typescript': patch
'@contractkit/plugin-python': patch
'@contractkit/plugin-kotlin': patch
'@contractkit/plugin-swift': patch
'@contractkit/plugin-csharp': patch
---

Generated SDKs refuse a path parameter of `.` or `..`. Percent-encoding leaves both alone and URL parsers resolve them, so `deleteItem('..')` on `/orgs/acme/items/{id}` sent `DELETE /orgs/acme/`. The call now fails before a request is made.

The Kotlin SDK also encodes a `/` inside a path parameter. Ktor split on it, so a value could add segments of its own.
