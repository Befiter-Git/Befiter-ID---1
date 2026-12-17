---
name: Central identity policy
description: Finalized business rules for identity creation, verification, and public IDs across BeFiter apps.
---

Store bulk-uploaded members stay pending and must not create central identities until Brand or Branch Super Admin approval. Approved Store members may be created with unverified contacts; manual Store registration retains its existing authorized OTP flow. Social direct signup requires successful mobile OTP. Store-to-Social Studio Login reuses the existing authorized Store verification handoff and must not prompt for a second OTP.

Identity creation and contact verification are separate. A central identity may initially have unverified email and phone. OTP attestations are app-scoped and bound to the exact contact value. Unverified contacts cannot independently establish ownership, link or merge identities. Social's existing email/mobile mismatch rejection must remain in place.

Every eligible member identity will have an immutable UUID and a separate immutable Public BeFiter ID in the form `BF-M-XXXXXXX`; IDs must be unique and never recycled. Existing UUIDs and app-local IDs remain unchanged. Store membership cancellation does not delete the central identity or other app links.

BeFiter.ID is the central identity database and reference service, not an intermediary dependency for existing Store–Social communication or daily business operations. Existing APIs, webhooks, OTP, Studio Login, bookings, memberships, check-ins, attendance, and other workflows must continue unchanged. Store and Social should keep only the minimum stable central reference needed in their existing member/user records; do not duplicate the Public ID locally unless a confirmed use case requires it.

**Why:** Store's approval lifecycle authorizes identity creation without asserting contact ownership, while Social's direct signup has a separate mandatory mobile OTP rule. Combining these concepts would either block valid Store-approved members or trust unverified contacts. Stable public IDs must not depend on mutable contact details. Keeping BeFiter.ID outside operational Store–Social paths preserves the currently working application architecture and avoids introducing a new availability dependency.

**How to apply:** Preserve Store approval and Studio Login handoff, Social's mismatch guard, app-specific accounts, and app-scoped contact proofs. Keep existing integrations and business workflows unchanged. Classify production records before assigning public IDs; do not assign to ambiguous or unapproved records without user approval. Require separate explicit approval for production schema changes and Public ID assignment.
