---
'@contractkit/core': minor
'@contractkit/plugin-typescript': patch
'@contractkit/plugin-python': patch
'@contractkit/plugin-kotlin': patch
'@contractkit/plugin-swift': patch
'@contractkit/plugin-csharp': patch
'@contractkit/plugin-bruno': patch
---

Plugins no longer delete a file outside the project root when their cache manifest names one. They warn and leave it alone, as the CLI does for its own orphans. The cleanup is shared, as `deleteStaleOutputs` in core.
