---
'@electron-agent-bridge/engine': patch
---

`fill` no longer reports success for a value the field does not hold. A field that formats what was typed
keeps its own formatting, and the step notes it: a phone or card mask ("+919876543210" shown as
"+91 98765-43210"), a country code or currency symbol added in front ("+1 555-1234", "$12.50"), or a
change of case. A field that rejected typing still gets the value set directly, but the value is now read
back.

Behaviour change: if the value did not stay (a controlled field reverted it, or it shows different
characters, such as a lost decimal point or sign), the step now fails with a hint to type the value as the
field shows it. Before, it succeeded with an "approximate" note.
