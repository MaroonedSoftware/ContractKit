---
'@contractkit/plugin-python': patch
---

Backslashes in a description are escaped in the generated Python docstring. `C:\users` started a `\u` escape, which made the whole module a `SyntaxError`.
