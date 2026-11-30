# AI prompt notes

This file records decisions and corrections made while building Seatbook, including where an initial AI approach would have been unsafe.

## Inventory concurrency

- **Initial temptation:** read availability in application code, compare it with the requested seat count, then insert a hold. That check-then-insert sequence can oversell when two requests read the same last seat.
- **Correction:** do the expiry update, inventory count, and hold insert inside one PostgreSQL transaction while locking the event row with `SELECT ... FOR UPDATE`. The lock is database-enforced and serializes claims for that event.

## Expiry accounting

- **Potential mistake:** count every row whose hold status is `active`; a delayed cleanup job could leave expired holds blocking seats.
- **Correction:** availability queries only count holds with `expires_at > now()`, and event reads and hold creation also lazily mark expired rows.

## Confirmation retries

- **Potential mistake:** make the confirm endpoint insert a booking every time, or only disable its button in the browser. A retried HTTP request must be safe regardless of UI behavior.
- **Correction:** persist the caller's idempotency key with a unique `(user_id, idempotency_key)` constraint and make each hold's `hold_id` unique in bookings. A repeated confirm reads and returns the stored booking.

## Ownership

- **Potential mistake:** rely on the page showing only the current user's reservations. Client-side filtering is not authorization.
- **Correction:** every hold/booking query used for confirmation or cancellation also filters by the authenticated user ID. Non-owners get `404`.

