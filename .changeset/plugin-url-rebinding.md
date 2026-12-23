---
'@contractkit/cli': patch
---

A plugin extension URL connects only to the addresses that were checked. The host was looked up once for the check and again for the request, so a DNS server could answer the second with a private address.
