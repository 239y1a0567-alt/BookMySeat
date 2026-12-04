import { closeDatabase, connectDatabase } from "./config/db.js";
import mongoose from "mongoose";
import { Booking, Event } from "./mongo/models.js";

try {
  await connectDatabase();
  await Promise.all([Event.init(), Booking.init()]);
  const collections = await mongoose.connection.db.listCollections().toArray();
  const required = ["users", "events", "categories", "venues", "seats", "bookings", "seatHolds", "payments"];
  const present = new Set(collections.map((collection) => collection.name));
  const missing = required.filter((name) => !present.has(name));
  if (missing.length) throw new Error(`MongoDB collections were not created: ${missing.join(", ")}.`);
  const events = await Event.find({ city: { $type: "string" } }).select("_id city cityNormalized").lean();
  const cityUpdates = events
    .filter((event) => event.cityNormalized !== normalizeCity(event.city))
    .map((event) => ({
      updateOne: {
        filter: { _id: event._id },
        update: { $set: { cityNormalized: normalizeCity(event.city) } },
      },
    }));
  if (cityUpdates.length) await Event.bulkWrite(cityUpdates);

  const bookings = await Booking.find({
    $or: [{ city: { $exists: false } }, { startsAt: { $exists: false } }, { endsAt: { $exists: false } }],
  }).select("_id eventId").lean();
  const bookingEventIds = [...new Set(bookings.map((booking) => booking.eventId))];
  const bookingEvents = await Event.find({ _id: { $in: bookingEventIds } }).select("_id city startsAt endsAt").lean();
  const eventById = new Map(bookingEvents.map((event) => [event._id, event]));
  const bookingUpdates = bookings.map((booking) => {
    const event = eventById.get(booking.eventId);
    return {
      updateOne: {
        filter: { _id: booking._id },
        update: {
          $set: {
            city: event?.city || null,
            startsAt: event?.startsAt || null,
            endsAt: event?.endsAt || null,
          },
        },
      },
    };
  });
  if (bookingUpdates.length) await Booking.bulkWrite(bookingUpdates);
  const legacyBookings = await Booking.find({
    $or: [{ confirmationId: { $exists: false } }, { paymentStatus: { $exists: false } }],
  }).select("_id").lean();
  const legacyUpdates = legacyBookings.map((booking) => ({
    updateOne: {
      filter: { _id: booking._id },
      update: { $set: { confirmationId: `legacy-${booking._id}`, paymentStatus: "legacy" } },
    },
  }));
  if (legacyUpdates.length) await Booking.bulkWrite(legacyUpdates);
  console.log(`MongoDB collections and indexes are ready; normalized ${cityUpdates.length} event cities and backfilled ${bookingUpdates.length} event snapshots and ${legacyUpdates.length} legacy booking records.`);
} finally {
  await closeDatabase();
}

function normalizeCity(city) {
  return String(city || "").trim().toLowerCase();
}
