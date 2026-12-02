import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { inTransaction, pool } from "./db.js";
import { seatLabel } from "./seating.js";

try {
  const schema = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
  await pool.query(schema);
  await seedDemoEvents();
  await backfillSeatClaims();
  console.log("PostgreSQL source schema and demo catalog are up to date.");
} finally {
  await pool.end();
}

async function seedDemoEvents() {
  const passwordHash = await bcrypt.hash(randomBytes(32).toString("hex"), 12);
  const { rows } = await pool.query(
    `INSERT INTO users(email, password_hash, role)
     VALUES ('seatbook-demo@seatbook.invalid', $1, 'user')
     ON CONFLICT (email) DO UPDATE SET role = 'user'
     RETURNING id`,
    [passwordHash],
  );
  const seed = await readFile(new URL("../db/seed.sql", import.meta.url), "utf8");
  for (const statement of seed.split(";").map((part) => part.trim()).filter(Boolean)) {
    if (statement.includes("$1")) await pool.query(statement, [rows[0].id]);
    else await pool.query(statement);
  }
}

async function backfillSeatClaims() {
  await inTransaction(async (client) => {
    const { rows: events } = await client.query(
      "SELECT id, capacity, seats_per_row FROM events ORDER BY id",
    );
    for (const event of events) {
      const expired = await client.query(
        `UPDATE holds SET status = 'expired'
         WHERE event_id = $1 AND status = 'active' AND expires_at <= clock_timestamp()
         RETURNING id`,
        [event.id],
      );
      if (expired.rowCount) {
        await client.query(
          "UPDATE seat_claims SET status = 'released' WHERE hold_id = ANY($1::bigint[]) AND status = 'held'",
          [expired.rows.map((hold) => hold.id)],
        );
      }

      const { rows: reservations } = await client.query(
        `SELECT h.id AS hold_id, h.seats, 'held' AS status, NULL::bigint AS booking_id, h.created_at
         FROM holds h
         WHERE h.event_id = $1 AND h.status = 'active' AND h.expires_at > clock_timestamp()
         UNION ALL
         SELECT h.id AS hold_id, b.seats, 'booked' AS status, b.id AS booking_id, b.created_at
         FROM bookings b
         JOIN holds h ON h.id = b.hold_id
         WHERE b.event_id = $1 AND b.status = 'confirmed'
         ORDER BY created_at, hold_id`,
        [event.id],
      );
      const reservedSeats = reservations.reduce((total, reservation) => total + reservation.seats, 0);
      if (reservedSeats > event.capacity) {
        throw new Error(`Cannot map reservations for event ${event.id}: claims exceed its capacity.`);
      }

      const { rows: existingClaims } = await client.query(
        `SELECT seat_index, hold_id, booking_id, status
         FROM seat_claims
         WHERE event_id = $1 AND status IN ('held', 'booked')`,
        [event.id],
      );
      const reservationByHold = new Map(reservations.map((reservation) => [String(reservation.hold_id), reservation]));
      const usedSeats = new Set();
      const claimsByHold = new Map();
      for (const claim of existingClaims) {
        const reservation = reservationByHold.get(String(claim.hold_id));
        if (
          !reservation ||
          reservation.status !== claim.status ||
          String(reservation.booking_id || "") !== String(claim.booking_id || "") ||
          claim.seat_index >= event.capacity ||
          usedSeats.has(claim.seat_index)
        ) {
          throw new Error(`Existing seat claims for event ${event.id} are inconsistent.`);
        }
        usedSeats.add(claim.seat_index);
        const holdKey = String(claim.hold_id);
        claimsByHold.set(holdKey, (claimsByHold.get(holdKey) || 0) + 1);
      }

      const pendingClaims = [];
      let nextSeatIndex = 0;
      for (const reservation of reservations) {
        const holdKey = String(reservation.hold_id);
        const existingCount = claimsByHold.get(holdKey) || 0;
        if (existingCount > reservation.seats) {
          throw new Error(`Existing seat claims exceed hold ${reservation.hold_id}.`);
        }
        for (let count = existingCount; count < reservation.seats; count += 1) {
          while (usedSeats.has(nextSeatIndex) && nextSeatIndex < event.capacity) nextSeatIndex += 1;
          if (nextSeatIndex >= event.capacity) {
            throw new Error(`No seat remains while mapping reservations for event ${event.id}.`);
          }
          const seatIndex = nextSeatIndex;
          usedSeats.add(seatIndex);
          nextSeatIndex += 1;
          pendingClaims.push({
            seatIndex,
            seatLabel: seatLabel(seatIndex, event.seats_per_row),
            holdId: reservation.hold_id,
            bookingId: reservation.booking_id,
            status: reservation.status,
          });
        }
      }

      for (let offset = 0; offset < pendingClaims.length; offset += 1000) {
        const batch = pendingClaims.slice(offset, offset + 1000);
        await client.query(
          `INSERT INTO seat_claims(event_id, seat_index, seat_label, hold_id, booking_id, status)
           SELECT $1, claim.seat_index, claim.seat_label, claim.hold_id, claim.booking_id, claim.status
           FROM unnest($2::integer[], $3::text[], $4::bigint[], $5::bigint[], $6::text[])
             AS claim(seat_index, seat_label, hold_id, booking_id, status)`,
          [
            event.id,
            batch.map((claim) => claim.seatIndex),
            batch.map((claim) => claim.seatLabel),
            batch.map((claim) => claim.holdId),
            batch.map((claim) => claim.bookingId),
            batch.map((claim) => claim.status),
          ],
        );
      }
    }
  });
}
