# YAAD Launch Offer Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Global Default-Deny**: All paths not explicitly matched (`/launch_offer/counter`, `/launch_claims/{uid}`, `/launch_recovery/{hash}`, `/gift_invites/{hash}`) are unconditionally denied (`allow read, write: if false`).
2. **Strict 730 Cap on Counter (`/launch_offer/counter`)**:
   - Can only be created with `count == 1` or updated when `existing().count < 730` and `incoming().count == existing().count + 1` (`1 <= count <= 730`).
   - Must be updated in the exact same atomic transaction that creates `/launch_claims/{request.auth.uid}` with matching `userNumber == incoming().count`, `batch` in `[1, 2]`, and `isGiftRecipient != true`.
3. **No Zero-Batch Claims (`/launch_claims/{uid}`)**:
   - `userNumber` must be an integer in `1..730` and `batch` must be `1` (`1..365`) or `2` (`366..730`). `batch == 0` is strictly forbidden.
   - A claim can only be created via an atomic counter increment, atomic consumption of `/launch_recovery/{recoveredFromHash}`, OR atomic redemption of `/gift_invites/{redeemedGiftHash}`.
   - `isGiftRecipient == true` and `giftIssuedHash` are preserved across device recovery so recipients can never re-gift and pioneers can never issue a second gift.
4. **One-Time Hashed Recovery Codes (`/launch_recovery/{hash}`)**:
   - Document ID `{hash}` must be a 64-character lowercase SHA-256 hex string (`^[a-f0-9]{64}$`). Raw recovery codes are never stored in Firestore.
   - Collection listing is forbidden (`allow list: if false`).
   - Only a user whose `/launch_claims/{uid}` document has the exact same `userNumber`, `batch`, `isGiftRecipient`, and `giftIssuedHash` can create `/launch_recovery/{hash}`.
   - Deletion of `/launch_recovery/{hash}` is only permitted by the original owner or in an atomic recovery transaction that writes `/launch_claims/{request.auth.uid}` with `recoveredFromHash == hash`.
5. **One-Time Pioneer Friend Gift Invites (`/gift_invites/{hash}`)**:
   - Document ID `{hash}` must be a 64-character lowercase SHA-256 hex string (`^[a-f0-9]{64}$`). Raw gift codes are never stored in Firestore.
   - Collection listing is forbidden (`allow list: if false`).
   - Only a verified pioneer (`isGiftRecipient != true` and no prior `giftIssuedHash` on `/launch_claims/{uid}`) can create `/gift_invites/{hash}`, and must atomically write `giftIssuedHash == hash` on `/launch_claims/{uid}` (strictly 1 gift invite per pioneer).
   - A gift invite can be redeemed at most once (`existing().status == 'available'` -> `incoming().status == 'redeemed'`) by another user (`issuerUid != request.auth.uid`) who has no existing `/launch_claims/{uid}`, atomically creating their claim with `isGiftRecipient: true` without incrementing `/launch_offer/counter`.

## 2. The "Dirty Dozen" + Gift Abuse Payloads (Must All Return `PERMISSION_DENIED`)
1. Unauthenticated read or write to `/launch_offer/counter`.
2. Incrementing `/launch_offer/counter` past 730 (`count: 731`).
3. Incrementing `/launch_offer/counter` by +2 (`count: existing.count + 2`).
4. Updating `/launch_offer/counter` without atomically creating `/launch_claims/{uid}`.
5. Creating `/launch_claims/{uid}` with `batch: 0` or `userNumber: 731`.
6. Creating `/launch_claims/{uid}` with mismatched batch (`userNumber: 500, batch: 1`).
7. Creating `/launch_claims/{uid}` for another user's UID (`uid != request.auth.uid`).
8. Creating `/launch_claims/{uid}` via `recoveredFromHash` when `/launch_recovery/{hash}` does not exist or without deleting it in the same transaction.
9. Listing `/launch_recovery` or `/gift_invites` (`allow list: if false`) to scrape hashes.
10. Creating `/gift_invites/{hash}` as a gift recipient (`isGiftRecipient == true`) or issuing a second gift when `giftIssuedHash` already exists on `/launch_claims/{uid}`.
11. Redeeming `/gift_invites/{hash}` more than once (`status != 'available'`) or self-redeeming (`issuerUid == request.auth.uid`).
12. Laundering `isGiftRecipient: true` off a claim via `/launch_recovery/{hash}` or injecting shadow fields into any document.
