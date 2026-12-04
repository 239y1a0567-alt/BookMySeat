# AI prompt notes

This file records decisions and corrections made while building Seatbook, including where an initial AI approach would have been unsafe.

The booking-system notes below describe the original PostgreSQL implementation. The active MongoDB design and migration corrections are recorded at the end.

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

## Visual seat selection

- **Potential mistake:** draw seat colors from aggregate hold and booking counts in the browser. Counts do not identify which seats are claimed, so any numbered map built from them would invent availability.
- **Correction:** add a persisted seat-claim record for each seat, keep the event-row lock for assignments, and add a partial unique index as a database-level duplicate-seat guard. Migrate existing active reservations deterministically, expose only database-backed seat states, and release claims in the same transaction as expiry/cancellation.
- **UI decision:** seat rows are configurable per event, and large maps are paged in bounded blocks so a high-capacity event does not return a million-seat response.

## Hold countdown

- **Potential mistake:** start a browser-only five-minute timer when the hold button is clicked. It would reset after refresh and could disagree across tabs, and it must not decide whether a booking is valid.
- **Correction:** use the database-generated `expires_at` timestamp and database time for the visible countdown, resume it from reservation data using a monotonic browser clock, and keep confirmation guarded by the backend's expiry check. A server-side sweeper releases expired seat claims; reads also lazily expire holds.
- **Implementation correction:** an initial UI patch expected a dialog structure that did not match the current app. I inspected the active event-dialog and reservation rendering code and integrated the hold panel into those existing flows instead of replacing the seat-map behavior.

## Event catalog and demo data

- **Potential mistake:** present invented schedules and venues as real events, or put category lists and fake availability in the frontend.
- **Correction:** event categories, schedule/location/pricing metadata, publication state, and inventory are served from PostgreSQL. Migration-provided sample listings are visibly labelled as demo data and can be replaced by an administrator.
- **Implementation correction:** the first migration attempt sent the multi-statement seed file as a parameterized PostgreSQL query, which PostgreSQL rejects. I split the trusted seed file into individual statements, parameterized only the organizer ID, then reran migration successfully. I also corrected the seed poster alias after PostgreSQL identified an invalid column reference.
- **Booking path:** general-admission quantities omit seat labels and use the existing server-side locked inventory transaction; the browser never derives or grants availability.
- **Image fallback correction:** the browser blocked remote Unsplash image requests even though the same image URLs responded successfully outside it. I downloaded and validated local JPEG assets for every demo listing, pointed demo records and category fallbacks at those assets, and retained a gradient fallback for custom posters that fail to load.

## PostgreSQL-to-MongoDB migration

- **Potential mistake:** replace the PostgreSQL connection string and start the app against MongoDB without moving or checking existing records. That would make existing users, events, and reservations appear lost.
- **Correction:** import from a repeatable-read, read-only PostgreSQL snapshot into empty MongoDB collections, preserve numeric IDs and stored password hashes, compare collection counts, validate references and seat inventory, and leave the PostgreSQL source untouched. The importer refuses to overwrite an existing target.
- **Potential mistake:** rely on a standalone MongoDB server for multi-document seat operations or use TTL deletion to release holds. Standalone servers cannot run the required transactions, and asynchronous TTL deletion is not suitable for inventory correctness.
- **Correction:** require a replica set, update each event inside the transaction to serialize inventory writes, and use unique active-seat and idempotency indexes. Application expiry transactions release claims; TTL deletion is not used.
- **Environment correction:** the installed MongoDB Windows service could not be reconfigured without administrator access. Rather than modify or stop that service, use a separate user-owned replica-set instance with its own persistent data directory and port.
- **Scope correction:** the PostgreSQL source has no payments table or payment records. Create the required empty `payments` collection, but do not fabricate transactions or imply that payment processing exists.

## Payment flow and deployment readiness

- **AI assistance:** reviewed the existing SeatBook booking and payment implementation, integrated the checkout UI with its current MongoDB holds and payment records, and kept test credentials out of frontend code. Payment integration tests use a mocked Razorpay API; no live payment or public deployment is claimed.
- **Payment corrections:** do not confirm a booking from the browser callback alone. Verify the Razorpay signature and captured payment with the server, reconcile the hold in a MongoDB transaction, and request a refund when a captured payment arrives after its hold expires. Store the gateway-reported method for payment history.
- **Hold TTL correction:** changed the configured local/default hold duration from five minutes to two minutes (`HOLD_TTL_SECONDS=120`) while retaining database-backed expiry and seat release logic.
- **Deployment review:** the project is a same-origin Express app locally. For Vercel static hosting plus a Render API, keep browser `/api/*` calls on the Vercel origin and proxy them to Render rather than changing the existing login cookie to cross-site mode. The Render health endpoint checks MongoDB readiness.
- **Secret hygiene:** `.env` and `.env.*` are ignored, with only `.env.example` allowed. The local `.env` is not tracked. A scan of reachable Git history found no committed `.env` files or common credential patterns; scan again before any push.
- **Testing:** `npm run build`, syntax checks, the MongoDB booking/payment integration suite, localhost HTTP checks, and an API assertion for the configured 120-second hold were run during preparation. Provider deployment, Atlas connectivity, Razorpay credentials, and production checkout still require the account owner to configure provider secrets and verify the live URLs.

