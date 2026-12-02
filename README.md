# Seatbook

Seatbook is an event-booking platform built with Node.js, Express, MongoDB, Mongoose, and a React-powered catalog. It supports movies, cricket, sports, entertainment, and other events, with category/search/city/date filters, event details, assigned-seat booking, general-admission quantities, short-lived holds, booking confirmation/cancellation, and an administrator dashboard.

## Run locally

Requirements: Node.js 20+ and MongoDB running as a replica set. MongoDB transactions are required for booking changes. For a local single-node replica set, configure MongoDB with `replSetName: rs0` and use:

```text
mongodb://127.0.0.1:27018/seatbook?replicaSet=rs0
```

For Atlas, use its replica-set connection string. Never put database credentials in frontend files or commit `.env`.

If the Windows MongoDB service is standalone, run a separate local replica-set process (or use Atlas) rather than changing a service you do not administer:

```powershell
$data = Join-Path $env:LOCALAPPDATA "SeatBook\MongoData"
New-Item -ItemType Directory -Force $data | Out-Null
mongod --replSet rs0 --port 27018 --dbpath $data --bind_ip 127.0.0.1
```

In another terminal, initialize it once with `mongosh`:

```powershell
mongosh "mongodb://127.0.0.1:27018/admin?directConnection=true" --eval "rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:27018' }] })"
```

1. Copy `.env.example` to `.env`, set `MONGODB_URI`, and set `JWT_SECRET` to a random value of at least 32 characters.
2. Install, prepare collections/indexes, and start:

   ```sh
   npm install
   npm run db:migrate
   npm start
   ```

3. Open `http://localhost:3000`.

Holds last five minutes by default (`HOLD_TTL_SECONDS=300`). Their server-generated expiration timestamps are stored in MongoDB; the countdown resumes from those timestamps after reload. Confirmation checks expiry on the server. An application sweeper and lazy expiry on reads release seats; TTL deletion is not used as inventory logic.

The PostgreSQL source can be imported without deleting or changing it. Keep its connection string in `POSTGRES_SOURCE_URL` (or `DATABASE_URL`), set `MONGODB_URI`, then run:

```sh
npm run db:import-postgres
```

The importer reads a consistent PostgreSQL snapshot, preserves numeric IDs, passwords, event metadata, posters, holds, bookings, and seat claims, verifies inventory reconciliation and destination counts, and records a one-time migration marker. It refuses to overwrite a populated MongoDB target. PostgreSQL remains untouched and available for rollback. The app uses MongoDB after import; do not remove the PostgreSQL source until you have independently verified the migration.

The import contains the current sample/demo listings across supported categories. Their schedules and venues are illustrative, not real event listings; replace or remove them from the administrator dashboard. Demo posters are bundled locally under `public/images/events/`. Sign up with your own account, then grant it administrator access:

```powershell
npm run admin:promote -- you@example.com
```

Sign out and back in to refresh the account role. Administrators can create, edit, publish, cancel, and categorize events, upload JPEG/PNG/WebP posters, set price and schedule details, choose assigned seating or general admission, and cancel bookings. Poster uploads are stored in MongoDB.

The React catalog source is `public/catalog.jsx`; `npm start` and `npm run dev` build the served `public/catalog.js` bundle automatically. Event availability and reservation outcomes come from the MongoDB APIs, not the catalog UI.

## Deploy

Deploy the Node service on a host that supports Node 20 and attach a persistent MongoDB replica set (for example, Atlas). Set `MONGODB_URI`, `JWT_SECRET` (at least 32 random characters), and optionally `HOLD_TTL_SECONDS` and `NODE_ENV=production` in the host's environment. Run `npm run db:migrate` before starting the service; use `npm start` as the start command. The service listens on the host-provided `PORT`.

Do not use an ephemeral database or a standalone MongoDB server for a deployed instance. Keep the database private and use the database provider's TLS settings.

## Correctness decisions

- Booking operations run in MongoDB transactions on a replica set. Every operation that changes or transfers seat claims increments the event's `inventoryVersion` inside its transaction; concurrent writes to the same event conflict and are retried by the MongoDB driver.
- Hold creation expires old holds, checks capacity, assigns seats, writes the hold and seat claims together, and uses a unique partial index on active `(eventId, seatIndex)` claims as a second database guard against overselling.
- Availability is exactly event capacity minus unexpired active holds and confirmed bookings. Seat maps read persisted seat claims, and the API raises an error if claim counts no longer reconcile with reservations.
- Holds stop counting when `expiresAt <= server time`. A background sweeper and lazy expiry on reads mark holds expired and release their seat claims. The browser countdown is informational only.
- Confirmation transfers an active hold to a booking in one transaction. Unique `(userId, idempotencyKey)` and `holdId` indexes enforce request and hold idempotency; retries return the stored booking.
- Hold and booking lookups include the authenticated owner. Another account receives `404` and cannot confirm/cancel the reservation.
- Cancellation releases its seat claims in the same transaction. General-admission quantities use the same inventory accounting and transaction rules as assigned seating.
- Event organizers can choose 2–12 seats per row (six by default). Seat maps are paged in bounded blocks so a high-capacity event does not return a million-seat response.
- Event categories, schedules, venue/city, pricing, publication state, and poster data are stored in MongoDB. Demo listings are clearly identified and replaceable.
- Admin routes check the user's MongoDB role on the server. Passwords remain bcrypt-hashed, and authentication uses a signed, HTTP-only cookie; clients can also send a bearer token.

## Tests

The integration test uses a newly generated database name under `TEST_MONGODB_URI` and drops only that temporary database after testing. Use a replica-set test database and never point it at production:

```powershell
$env:TEST_MONGODB_URI = "mongodb://127.0.0.1:27018/seatbook_test?replicaSet=rs0"
npm test
```

The test covers city and date filtering, booking city/schedule snapshots, concurrent claims on the last seat, idempotent confirmation, owner checks, cancellation/reconciliation, TTL expiry/rebooking, resumed expiry timestamps, seat-map pagination, and general admission.

## API overview

- `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/events`, `GET /api/events`, `GET /api/events?city=Bengaluru&date=2030-07-14` (city and UTC calendar date can be combined; omit either filter to broaden results)
- `GET /api/events/:eventId/seats?page=0` (also `GET /api/seats/:eventId`) for persisted seat status (20 rows per page)
- `POST /api/events/:eventId/holds` with `{ "seats": 1, "seatNumbers": ["A1"] }` (`seatNumbers` is optional)
- `POST /api/holds/:holdId/confirm` or `POST /api/bookings/confirm` with `{ "holdId": 1 }` and an `Idempotency-Key` header
- `GET /api/bookings/:bookingId`, `DELETE /api/holds/:holdId`, `DELETE /api/bookings/:bookingId`
- `GET /api/me/reservations`
- `GET /api/categories`, `GET /api/events/:eventId`
- Admin event, poster, and reservation endpoints are under `/api/admin/` and require administrator access.

MongoDB collections used: `users`, `events`, `categories`, `venues`, `seats`, `bookings`, `seatHolds`, and `payments`. The former PostgreSQL schema has no payment records, so the new `payments` collection starts empty; the app does not invent or charge payments.

Event city/date filters are applied by the MongoDB query. Confirmed bookings retain a city and scheduled-time snapshot so a user's reservation history remains tied to the event details at confirmation.
