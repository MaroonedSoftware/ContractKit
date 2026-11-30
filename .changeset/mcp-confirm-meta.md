---
'@contractkit/plugin-typescript': minor
---

A generated MCP tool whose operation sets `mcp: { confirm: true }` reports `'contractkit/confirm': true` in its definition's `_meta`, beside `contractkit/security` and `contractkit/area`. The handler itself is unchanged: the server reads the flag and runs its own confirmation before dispatching the call. Tools without the flag carry no such key, so existing output is unchanged.
