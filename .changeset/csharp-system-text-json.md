---
'@contractkit/plugin-csharp': patch
---

The scaffolded `.csproj` now references `System.Text.Json` 10.0.16 on the `netstandard2.0` leg. 10.0.0 through 10.0.15 are flagged for GHSA-jhxf-6qff-p2jg and GHSA-mr7c-36pq-2g89, which fails `dotnet build` with NU1903 wherever warnings are errors. The `.csproj` is written once and never overwritten, so an existing project keeps its pin: change its `System.Text.Json` reference to 10.0.16 yourself.
