---
'@contractkit/plugin-python': minor
---

The generated Python SDK can close its HTTP connections, with `async with Sdk(...) as sdk:` or `await sdk.aclose()`. Every client held an `httpx.AsyncClient` that nothing closed.
