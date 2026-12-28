---
'@electron-agent-bridge/engine': patch
---

On macOS, pressing `Meta+C`, `Meta+X`, `Meta+V`, `Meta+A`, `Meta+Z` or `Meta+Shift+Z` with `act` now copies, cuts, pastes, selects all, undoes or redoes, as a real keystroke does. Key events alone do not run these editing commands on macOS.
