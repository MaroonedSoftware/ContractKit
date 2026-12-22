---
'@contractkit/cli': minor
---

`rootDir` resolves against the config file's directory instead of the current one, so `contractkit` works from a subfolder. If you pass `--config` a file in another directory and relied on the current directory as the root, set `rootDir` to point there.

A `contractkit.config.json` that is not valid JSON is an error. It was skipped, and the CLI printed its help text as if there were no config.
