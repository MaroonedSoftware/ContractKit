---
'@contractkit/cli': patch
---

The guard on `http://` plugin extension URLs blocks an IPv4 address written inside an IPv6 one. `http://[::ffff:169.254.169.254]/` passed it, since the URL parser rewrites that to a hex form. It also blocks `100.64.0.0/10` and the other ranges that are not public.
