# Firebase Security Spec

## Data Invariants
1. A user cannot be an Administrator unless they are the first user or promoted by another Administrator.
2. A user can only register for one event and one date at a time.
3. Event registration counts must be atomatically updated.
4. Users can only edit their own profiles.
5. Inscriptions cannot exceed the maximum limit defined for a date.

## The Dirty Dozen Payloads (Targeting Denial)
1. **Privilege Escalation**: Attempt to create a user with `role: "Administrador"` when not first user.
2. **Identity Spoofing**: Attempt to update another user's profile.
3. **Ghost Field**: Attempt to add `isVerified: true` to a user document.
4. **ID Poisoning**: Attempt to create a date with a 2MB string as ID.
5. **Registration Overflow**: Attempt to increment `currentInscriptions` beyond `maxInscriptions`.
6. **Relational Sync Bypass**: Registering for a date without updating the user profile.
7. **Cross-Event Registration**: User A registers for Event B's date but Event ID in profile says Event C.
8. **Admin-only bypass**: Non-admin attempting to create an event.
9. **Size Attack**: Sending a 1MB string in `fullName`.
10. **Domain Bypass**: Registering with a Gmail account.
11. **Status Lock**: Modifying a completed event (if terminal status existed, but here we have inscription limits).
12. **Null Pointer**: Reading a non-existent user profile without auth check.

## Test Runner (Conceptual)
All the above should return `PERMISSION_DENIED`.
