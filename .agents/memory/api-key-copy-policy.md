---
name: API key copying policy
description: Approved security boundary for displaying and copying application API credentials.
---

The user explicitly approved one-time copying of newly generated API keys on
2026-12-01. Do not add later retrieval of full keys or recoverable credential
storage as a convenience feature without a new explicit security decision.

**Why:** The user chose the one-time-copy recommendation after discussing the
additional exposure from storing recoverable credentials.

**How to apply:** Keep new keys available only during the generation dialog and
guide the administrator to save them directly in the consuming application's
secret store or a password manager. This preference is not authorization to
publish, generate production keys or revoke existing ones.
