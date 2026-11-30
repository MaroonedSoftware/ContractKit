---
'@contractkit/core': minor
---

Add `confirm` to the `mcp` settings block: `mcp: { confirm: true }` declares that a call to the operation's tool needs the person's own confirmation in their MCP client before it runs. It parses to `McpConfigNode.confirm` and round-trips through the printer. Any value other than `true` or `false` is a compile-time error.
