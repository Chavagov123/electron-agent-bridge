---
'@electron-agent-bridge/engine': patch
---

`fill` no longer reports success for a value the field does not hold. A field that formats what was typed
(a phone or card mask, e.g. "+919876543210" shown as "+91 98765-43210") keeps its own formatting, and the
step notes it. A field that rejected typing still gets the value set directly, but the value is now read
back. If it did not stay (a controlled field reverted it), the step fails with a hint to type the value as
the field shows it.
