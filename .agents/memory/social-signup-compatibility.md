---
name: Social signup compatibility
description: Compatibility boundary for central identity changes affecting Social signup.
---

BeFiter.Social already checks whether submitted email and mobile resolve to the same BeFiter.ID identity during signup. Preserve its fail-closed mismatch block and avoid redesigning the working signup journey unnecessarily. Central-service changes should be additive and versioned until Store and Social callers have explicitly migrated.

**Why:** A mismatch block prevents linking two identities that disagree across submitted contacts. Replacing or bypassing it could attach one person's app account to another person's central identity.

**How to apply:** Keep the current check operational during any migration. A new endpoint may strengthen positive-match proof and return explicit conflict states, but must never silently merge or link based on an unverified email or recycled phone. Coordinate consumer changes before retiring legacy routes.
