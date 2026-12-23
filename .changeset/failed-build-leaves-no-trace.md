---
'@contractkit/core': minor
'@contractkit/cli': patch
'@contractkit/plugin-typescript': patch
'@contractkit/plugin-python': patch
'@contractkit/plugin-kotlin': patch
'@contractkit/plugin-swift': patch
'@contractkit/plugin-csharp': patch
'@contractkit/plugin-bruno': patch
---

A failed build no longer deletes generated files or marks changed ones as up to date. Plugins deleted stale outputs and saved their incremental manifest before the outcome was known, so with `cache` on, the next good build skipped the affected files and left them stale until `--force`.

Plugins defer that work with `commitOutputs(ctx, { beforeWrite, afterWrite })`, new in core, over the optional `PluginContext.onCommit`. The CLI runs it only when the build succeeds. A host without `onCommit` gets the old behaviour.
