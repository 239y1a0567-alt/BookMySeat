import "dotenv/config";
import mongoose from "mongoose";
import { pool } from "./db.js";
import { connectDatabase, closeDatabase, nextId, withTransaction } from "./config/db.js";
import {
  Booking,
  Category,
  Event,
  Hold,
  MigrationMetadata,
  Payment,
  Seat,
  User,
  Venue,
} from "./mongo/models.js";

if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI must be set.");
if (!process.env.POSTGRES_SOURCE_URL && !process.env.DATABASE_URL) {
  throw new Error("POSTGRES_SOURCE_URL or DATABASE_URL must point to the PostgreSQL source.");
}

const sourceClient = await pool.connect();
let connectedToMongo = false;

try {
  await connectDatabase();
  connectedToMongo = true;
  await sourceClient.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const [users, categories, events, holds, bookings, seatClaims] = await Promise.all([
    sourceClient.query("SELECT id, email, password_hash, role, created_at FROM users ORDER BY id"),
    sourceClient.query("SELECT id, parent_id, slug, name, sort_order, created_at FROM event_categories ORDER BY id"),
    sourceClient.query(
      `SELECT id, organizer_id, name, capacity, seats_per_row, category_id, description,
          image_url, poster_data, poster_mime, starts_at, venue, city, price_per_seat,
          currency, seating_mode, status, is_demo, demo_key, featured, offer_label, created_at
       FROM events ORDER BY id`,
    ),
    sourceClient.query("SELECT id, event_id, user_id, seats, status, expires_at, created_at FROM holds ORDER BY id"),
    sourceClient.query(
      "SELECT id, event_id, user_id, hold_id, seats, idempotency_key, status, created_at FROM bookings ORDER BY id",
    ),
    sourceClient.query(
      "SELECT id, event_id, seat_index, seat_label, hold_id, booking_id, status, created_at FROM seat_claims ORDER BY id",
    ),
  ]);
  await sourceClient.query("COMMIT");

  const sourceRows = {
    users: users.rows,
    categories: categories.rows,
    events: events.rows,
    holds: holds.rows,
    bookings: bookings.rows,
    seats: seatClaims.rows,
  };
  const sourceCounts = Object.fromEntries(
    Object.entries(sourceRows).map(([name, rows]) => [name, rows.length]),
  );
  validateSource(sourceRows);

  const imported = await withTransaction(async (session) => {
    if (await MigrationMetadata.findById("postgresql-v1").session(session)) {
      throw new Error("PostgreSQL import was already completed; refusing to overwrite MongoDB data.");
    }
    const targetCounts = [];
    for (const model of [User, Category, Event, Hold, Booking, Seat, Venue, Payment]) {
      targetCounts.push(await model.countDocuments({}).session(session));
    }
    if (targetCounts.some((count) => count !== 0)) {
      throw new Error("MongoDB target collections are not empty; refusing to overwrite existing data.");
    }

    const now = new Date();
    const eventById = new Map(sourceRows.events.map((row) => [row.id, row]));
    const expiredHoldIds = new Set(
      sourceRows.holds
        .filter((hold) => hold.status === "active" && new Date(hold.expires_at) <= now)
        .map((hold) => hold.id),
    );
    const holdById = new Map(sourceRows.holds.map((hold) => [hold.id, hold]));
    const claimsByHold = new Map();
    for (const claim of sourceRows.seats) {
      const current = claimsByHold.get(claim.hold_id) || [];
      current.push(claim);
      claimsByHold.set(claim.hold_id, current);
    }

    const venueKeys = new Map();
    for (const event of sourceRows.events) {
      if (!event.venue) continue;
      const key = venueKey(event.venue, event.city);
      if (!venueKeys.has(key)) venueKeys.set(key, { name: event.venue, city: event.city });
    }
    const venueIdByKey = new Map();
    const venueDocuments = [];
    for (const [normalizedKey, venue] of venueKeys) {
      const id = await nextId("venues", session);
      venueIdByKey.set(normalizedKey, id);
      venueDocuments.push({ _id: id, ...venue, normalizedKey });
    }

    if (sourceRows.users.length) {
      await User.insertMany(sourceRows.users.map((row) => ({
        _id: row.id,
        email: row.email,
        passwordHash: row.password_hash,
        role: row.role,
        createdAt: row.created_at,
      })), { session });
    }
    if (sourceRows.categories.length) {
      await Category.insertMany(sourceRows.categories.map((row) => ({
        _id: row.id,
        parentId: row.parent_id,
        slug: row.slug,
        name: row.name,
        sortOrder: row.sort_order,
        createdAt: row.created_at,
      })), { session });
    }
    if (venueDocuments.length) await Venue.insertMany(venueDocuments, { session });
    if (sourceRows.events.length) {
      await Event.insertMany(sourceRows.events.map((row) => ({
        _id: row.id,
        organizerId: row.organizer_id,
        name: row.name,
        capacity: row.capacity,
        seatsPerRow: row.seats_per_row,
        categoryId: row.category_id,
        description: row.description,
        imageUrl: row.image_url,
        posterData: row.poster_data,
        posterMime: row.poster_mime,
        startsAt: row.starts_at,
        venue: row.venue,
        venueId: row.venue ? venueIdByKey.get(venueKey(row.venue, row.city)) : null,
        city: row.city,
        cityNormalized: normalizeCity(row.city) || null,
        pricePerSeat: row.price_per_seat === null
          ? null
          : mongoose.Types.Decimal128.fromString(String(row.price_per_seat)),
        currency: row.currency.trim(),
        seatingMode: row.seating_mode,
        status: row.status,
        isDemo: row.is_demo,
        demoKey: row.demo_key,
        featured: row.featured,
        offerLabel: row.offer_label,
        createdAt: row.created_at,
      })), { session });
    }
    if (sourceRows.holds.length) {
      await Hold.insertMany(sourceRows.holds.map((row) => ({
        _id: row.id,
        eventId: row.event_id,
        userId: row.user_id,
        seats: row.seats,
        seatNumbers: (claimsByHold.get(row.id) || [])
          .sort((a, b) => a.seat_index - b.seat_index)
          .map((claim) => claim.seat_label),
        status: expiredHoldIds.has(row.id) ? "expired" : row.status,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
      })), { session });
    }
    if (sourceRows.bookings.length) {
      await Booking.insertMany(sourceRows.bookings.map((row) => ({
        _id: row.id,
        eventId: row.event_id,
        userId: row.user_id,
        holdId: row.hold_id,
        seats: row.seats,
        seatNumbers: (claimsByHold.get(row.hold_id) || [])
          .sort((a, b) => a.seat_index - b.seat_index)
          .map((claim) => claim.seat_label),
        city: eventById.get(row.event_id)?.city || null,
        startsAt: eventById.get(row.event_id)?.starts_at || null,
        idempotencyKey: row.idempotency_key,
        status: row.status,
        paymentStatus: "legacy",
        confirmationId: `legacy-${row.id}`,
        createdAt: row.created_at,
      })), { session });
    }
    if (sourceRows.seats.length) {
      await Seat.insertMany(sourceRows.seats.map((row) => {
        const hold = holdById.get(row.hold_id);
        const expired = hold && expiredHoldIds.has(hold.id) && row.status === "held";
        const status = expired ? "released" : row.status;
        return {
          _id: row.id,
          eventId: row.event_id,
          seatIndex: row.seat_index,
          seatLabel: row.seat_label,
          holdId: row.hold_id,
          bookingId: row.booking_id,
          status,
          active: status === "held" || status === "booked",
          createdAt: row.created_at,
        };
      }), { session });
    }

    for (const [name, rows] of Object.entries(sourceRows)) {
      const maxId = rows.reduce((maximum, row) => Math.max(maximum, row.id), 0);
      if (maxId) {
        await Counter.updateOne(
          { _id: name === "seats" ? "seats" : name === "holds" ? "seatHolds" : name },
          { $set: { value: maxId } },
          { upsert: true, session },
        );
      }
    }
    const maxVenueId = venueDocuments.reduce((maximum, venue) => Math.max(maximum, venue._id), 0);
    if (maxVenueId) {
      await Counter.updateOne({ _id: "venues" }, { $set: { value: maxVenueId } }, { upsert: true, session });
    }

    const targetModels = { users: User, categories: Category, events: Event, holds: Hold, seats: Seat, bookings: Booking };
    const importedCounts = {};
    for (const [name, model] of Object.entries(targetModels)) {
      importedCounts[name] = await model.countDocuments({}).session(session);
      if (importedCounts[name] !== sourceCounts[name]) {
        throw new Error(`MongoDB verification failed for ${name}: source ${sourceCounts[name]}, target ${importedCounts[name]}.`);
      }
    }
    await new MigrationMetadata({
      _id: "postgresql-v1",
      completedAt: new Date(),
      sourceCounts,
    }).save({ session });
    return {
      importedCounts,
      venues: venueDocuments.length,
    };
  });
  console.log(JSON.stringify({
    migration: "verified",
    source: "PostgreSQL",
    target: "MongoDB",
    importedCounts: imported.importedCounts,
    venues: imported.venues,
    payments: 0,
    postgresPreserved: true,
  }, null, 2));
} catch (error) {
  await sourceClient.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  sourceClient.release();
  await pool.end();
  if (connectedToMongo) await closeDatabase();
}

function venueKey(name, city) {
  return `${name.trim().toLocaleLowerCase("en-US")}|${(city || "").trim().toLocaleLowerCase("en-US")}`;
}

function normalizeCity(city) {
  return String(city || "").trim().toLowerCase();
}

function validateSource({ users, categories, events, holds, bookings, seats }) {
  const userIds = new Set(users.map((row) => row.id));
  const categoryIds = new Set(categories.map((row) => row.id));
  const eventById = new Map(events.map((row) => [row.id, row]));
  const holdById = new Map(holds.map((row) => [row.id, row]));
  const bookingIds = new Set(bookings.map((row) => row.id));
  if (userIds.size !== users.length || categoryIds.size !== categories.length || eventById.size !== events.length) {
    throw new Error("PostgreSQL source contains duplicate primary keys.");
  }
  for (const event of events) {
    if (!userIds.has(event.organizer_id) || (event.category_id !== null && !categoryIds.has(event.category_id))) {
      throw new Error(`PostgreSQL event ${event.id} references a missing user or category.`);
    }
    if (!Number.isSafeInteger(event.capacity) || event.capacity < 1) {
      throw new Error(`PostgreSQL event ${event.id} has invalid capacity.`);
    }
  }
  for (const hold of holds) {
    if (!eventById.has(hold.event_id) || !userIds.has(hold.user_id)) {
      throw new Error(`PostgreSQL hold ${hold.id} references a missing event or user.`);
    }
  }
  for (const booking of bookings) {
    if (!eventById.has(booking.event_id) || !userIds.has(booking.user_id) || !holdById.has(booking.hold_id)) {
      throw new Error(`PostgreSQL booking ${booking.id} references missing source data.`);
    }
  }
  for (const seat of seats) {
    if (!eventById.has(seat.event_id) || !holdById.has(seat.hold_id) || (seat.booking_id && !bookingIds.has(seat.booking_id))) {
      throw new Error(`PostgreSQL seat claim ${seat.id} references missing source data.`);
    }
  }
  const activeByEvent = new Map();
  const seatClaimsByEvent = new Map();
  const now = Date.now();
  for (const hold of holds) {
    if (hold.status === "active" && new Date(hold.expires_at).getTime() > now) {
      activeByEvent.set(hold.event_id, (activeByEvent.get(hold.event_id) || 0) + hold.seats);
    }
  }
  for (const booking of bookings) {
    if (booking.status === "confirmed") {
      activeByEvent.set(booking.event_id, (activeByEvent.get(booking.event_id) || 0) + booking.seats);
    }
  }
  for (const seat of seats) {
    const hold = holdById.get(seat.hold_id);
    const expiredHold = hold.status === "active" && new Date(hold.expires_at).getTime() <= now;
    if ((seat.status === "held" && !expiredHold) || seat.status === "booked") {
      seatClaimsByEvent.set(seat.event_id, (seatClaimsByEvent.get(seat.event_id) || 0) + 1);
    }
  }
  for (const [eventId, event] of eventById) {
    const reservations = activeByEvent.get(eventId) || 0;
    const claims = seatClaimsByEvent.get(eventId) || 0;
    if (reservations > event.capacity || reservations !== claims) {
      throw new Error(`PostgreSQL inventory does not reconcile for event ${eventId}.`);
    }
  }
}
