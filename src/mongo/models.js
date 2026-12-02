import mongoose from "mongoose";

const { Schema } = mongoose;

const userSchema = new Schema({
  _id: Number,
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ["user", "admin"], default: "user" },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "users" });

const categorySchema = new Schema({
  _id: Number,
  parentId: { type: Number, default: null },
  slug: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  sortOrder: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "categories" });

const eventSchema = new Schema({
  _id: Number,
  organizerId: { type: Number, required: true },
  name: { type: String, required: true },
  capacity: { type: Number, required: true, min: 1 },
  seatsPerRow: { type: Number, default: 6 },
  categoryId: { type: Number, default: null },
  description: { type: String, default: "" },
  imageUrl: { type: String, default: null },
  posterData: { type: Buffer, default: null },
  posterMime: { type: String, default: null },
  startsAt: { type: Date, default: null },
  venue: { type: String, default: null },
  venueId: { type: Number, default: null },
  city: { type: String, default: null },
  cityNormalized: { type: String, default: null },
  pricePerSeat: { type: Schema.Types.Decimal128, default: null },
  currency: { type: String, default: "INR" },
  seatingMode: { type: String, enum: ["reserved", "general"], default: "reserved" },
  status: { type: String, enum: ["draft", "published", "cancelled"], default: "published" },
  isDemo: { type: Boolean, default: false },
  demoKey: { type: String, default: null },
  featured: { type: Boolean, default: false },
  offerLabel: { type: String, default: null },
  inventoryVersion: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "events" });
eventSchema.index({ demoKey: 1 }, { unique: true, partialFilterExpression: { demoKey: { $type: "string" } } });
eventSchema.index({ status: 1, startsAt: 1 });
eventSchema.index({ status: 1, cityNormalized: 1, startsAt: 1 });
eventSchema.index({ categoryId: 1, city: 1 });

const venueSchema = new Schema({
  _id: Number,
  name: { type: String, required: true },
  city: { type: String, default: null },
  normalizedKey: { type: String, required: true, unique: true },
}, { versionKey: false, collection: "venues" });

const holdSchema = new Schema({
  _id: Number,
  eventId: { type: Number, required: true },
  userId: { type: Number, required: true },
  seats: { type: Number, required: true, min: 1 },
  seatNumbers: { type: [String], default: [] },
  status: { type: String, enum: ["active", "cancelled", "expired", "confirmed"], default: "active" },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "seatHolds" });
holdSchema.index({ eventId: 1, status: 1, expiresAt: 1 });
holdSchema.index({ userId: 1, createdAt: -1 });

const bookingSchema = new Schema({
  _id: Number,
  eventId: { type: Number, required: true },
  userId: { type: Number, required: true },
  holdId: { type: Number, required: true, unique: true },
  seats: { type: Number, required: true, min: 1 },
  seatNumbers: { type: [String], default: [] },
  city: { type: String, default: null },
  startsAt: { type: Date, default: null },
  idempotencyKey: { type: String, required: true },
  status: { type: String, enum: ["confirmed", "cancelled"], default: "confirmed" },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "bookings" });
bookingSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true });
bookingSchema.index({ eventId: 1, status: 1 });
bookingSchema.index({ userId: 1, createdAt: -1 });

const seatSchema = new Schema({
  _id: Number,
  eventId: { type: Number, required: true },
  seatIndex: { type: Number, required: true, min: 0 },
  seatLabel: { type: String, required: true },
  holdId: { type: Number, required: true },
  bookingId: { type: Number, default: null },
  status: { type: String, enum: ["held", "booked", "released"], required: true },
  active: { type: Boolean, required: true },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "seats" });
seatSchema.index({ eventId: 1, seatIndex: 1 }, { unique: true, partialFilterExpression: { active: true } });
seatSchema.index({ holdId: 1, seatIndex: 1 });
seatSchema.index({ bookingId: 1, seatIndex: 1 });

const paymentSchema = new Schema({
  bookingId: { type: Number, required: true },
  status: { type: String, required: true },
  amount: { type: Schema.Types.Decimal128, required: true },
  currency: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "payments" });

const counterSchema = new Schema({
  _id: { type: String },
  value: { type: Number, required: true, default: 0 },
}, { versionKey: false, collection: "counters" });

const migrationSchema = new Schema({
  _id: { type: String },
  completedAt: { type: Date, required: true },
  sourceCounts: { type: Schema.Types.Mixed, required: true },
}, { versionKey: false, collection: "migrationMetadata" });

function model(name, schema, collection) {
  return mongoose.models[name] || mongoose.model(name, schema, collection);
}

export const User = model("User", userSchema, "users");
export const Category = model("Category", categorySchema, "categories");
export const Event = model("Event", eventSchema, "events");
export const Venue = model("Venue", venueSchema, "venues");
export const Hold = model("SeatHold", holdSchema, "seatHolds");
export const Booking = model("Booking", bookingSchema, "bookings");
export const Seat = model("Seat", seatSchema, "seats");
export const Payment = model("Payment", paymentSchema, "payments");
export const Counter = model("Counter", counterSchema, "counters");
export const MigrationMetadata = model("MigrationMetadata", migrationSchema, "migrationMetadata");
