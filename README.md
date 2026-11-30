# Seatbook

Seatbook is an event-seat reservation app built with Node.js, Express, and PostgreSQL. It supports accounts, event creation, live availability, short-lived holds, booking confirmation/cancellation, and a user's own reservation list.

## Run locally

Requirements: Node.js 20+ and PostgreSQL.

1. Create a PostgreSQL database named `seatbook`.
2. Copy `.env.example` to `.env`, set `DATABASE_URL`, and set `JWT_SECRET` to a random value of at least 32 characters.
3. Install and initialize:

   ```sh
   npm install
   npm run db:migrate
   npm start
   ```

4. Open `http://localhost:3000`.

The server reads environment variables directly. For local `.env` loading, use your shell/IDE environment configuration or a compatible environment loader.

## Deploy

Deploy the Node service on a host that supports Node 20 and attach a persistent managed PostgreSQL database. Set `DATABASE_URL`, `JWT_SECRET` (at least 32 random characters), and optionally `HOLD_TTL_SECONDS` and `NODE_ENV=production` in the host's environment settings. Run `npm run db:migrate` against the production database before starting the service; use `npm start` as the start command. The service listens on the host-provided `PORT`.

Do not use an ephemeral database or a process-local database for a deployed instance. Keep the database private and use the provider's SSL connection settings as needed (`PGSSLMODE=require` is supported).

## Correctness decisions

- Every operation that changes or transfers seat claims locks the corresponding event row with PostgreSQL `SELECT ... FOR UPDATE`. Hold creation expires old holds and checks the sum of active holds and confirmed bookings while holding that lock, then inserts its hold in the same transaction. Concurrent requests for the last seat serialize at the database.
- Holds stop counting when `expires_at <= now()`. Event browsing lazily marks expired holds and computes availability as capacity minus unexpired active holds and confirmed bookings.
- Confirmation transfers an active hold to a booking in one transaction. A unique `(user_id, idempotency_key)` constraint stores the confirm result; `hold_id` is unique as well, so one hold cannot create a second booking. Replaying a key returns the stored booking.
- Hold and booking lookups include the authenticated owner in the SQL predicate. Another account receives `404` and cannot confirm/cancel the reservation.
- Cancelling an active hold or confirmed booking changes its state in a transaction under the same event lock, immediately returning its seats to availability.
- Passwords are bcrypt-hashed. Authentication uses a signed, HTTP-only cookie; clients can also send a bearer token.

## Tests

The integration test exercises simultaneous last-seat claims, idempotent confirmation, owner checks, cancellation/reconciliation, and TTL expiry against PostgreSQL. It uses a dedicated test database and removes its test records.

```powershell
$env:TEST_DATABASE_URL = "postgres://postgres:postgres@localhost:5432/seatbook_test"
npm test
```

The test applies the schema to that database. Never point `TEST_DATABASE_URL` at production data.

## API overview

- `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/events`, `GET /api/events`
- `POST /api/events/:eventId/holds` with `{ "seats": 1 }`
- `POST /api/holds/:holdId/confirm` with an `Idempotency-Key` header
- `DELETE /api/holds/:holdId`, `DELETE /api/bookings/:bookingId`
- `GET /api/me/reservations`

