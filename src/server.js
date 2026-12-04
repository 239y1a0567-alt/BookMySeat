import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  Booking,
  Category,
  Event,
  Hold,
  Payment,
  Seat,
  User,
  Venue,
} from "./mongo/models.js";
import {
  closeDatabase,
  connectDatabase,
  lockEvent,
  nextId,
  withTransaction,
} from "./config/db.js";
import { seatIndexFromLabel, seatLabel } from "./seating.js";

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be set to at least 32 characters");
}

const app = express();
const port = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);
const holdTtlSeconds = Number(process.env.HOLD_TTL_SECONDS || 120);
const taxPercent = Number(process.env.GST_PERCENT || 0);
const cookieName = "seatbook_token";

if (!Number.isInteger(holdTtlSeconds) || holdTtlSeconds < 1 || holdTtlSeconds > 86400) {
  throw new Error("HOLD_TTL_SECONDS must be an integer between 1 and 86400");
}
if (!Number.isFinite(taxPercent) || taxPercent < 0 || taxPercent > 100) {
  throw new Error("GST_PERCENT must be a number between 0 and 100");
}

app.disable("x-powered-by");
app.post("/api/payments/webhook", express.raw({ type: "application/json", limit: "64kb" }), handleRazorpayWebhook);
app.use(express.json({ limit: "16kb" }));
app.get("/healthz", (_req, res) => {
  const connected = mongoose.connection.readyState === 1;
  return res.status(connected ? 200 : 503).json({
    status: connected ? "ok" : "unavailable",
    database: connected ? "connected" : "disconnected",
  });
});
app.use((req, _res, next) => {
  req.cookies = Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const separator = part.indexOf("=");
        return [part.slice(0, separator), decodeURIComponent(part.slice(separator + 1))];
      }),
  );
  next();
});

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function routeId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function authenticate(req, res, next) {
  const token = req.cookies?.[cookieName] || req.headers.authorization?.replace(/^Bearer /i, "");
  if (!token) return sendError(res, 401, "Sign in required.");
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    if (!Number.isSafeInteger(req.user.id)) return sendError(res, 401, "Session expired. Please sign in again.");
    return next();
  } catch {
    return sendError(res, 401, "Session expired. Please sign in again.");
  }
}

async function requireAdmin(req, res, next) {
  try {
    const user = await User.findById(req.user.id).select("role");
    if (user?.role !== "admin") return sendError(res, 403, "Administrator access required.");
    req.user.role = "admin";
    return next();
  } catch (error) {
    return next(error);
  }
}

function setSession(res, user) {
  const token = jwt.sign({ id: user._id, email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
  res.cookie(cookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  });
}

function publicUser(user) {
  return { id: user._id, email: user.email, isAdmin: user.role === "admin" };
}

function isDuplicateKey(error) {
  return error?.code === 11000;
}

function asPlainEvent(event) {
  const doc = event.toObject ? event.toObject() : event;
  return {
    id: doc._id,
    organizer_id: doc.organizerId,
    name: doc.name,
    capacity: doc.capacity,
    seats_per_row: doc.seatsPerRow,
    category_id: doc.categoryId,
    description: doc.description,
    image_url: doc.imageUrl,
    venue: doc.venue,
    city: doc.city,
    starts_at: doc.startsAt,
    ends_at: doc.endsAt,
    price_per_seat: doc.pricePerSeat?.toString() ?? null,
    currency: doc.currency,
    seating_mode: doc.seatingMode,
    status: doc.status,
    is_demo: doc.isDemo,
    featured: doc.featured,
    offer_label: doc.offerLabel,
    created_at: doc.createdAt,
  };
}

async function ensureVenue(name, city, session) {
  if (!name) return null;
  const normalizedKey = `${name.trim().toLocaleLowerCase("en-US")}|${(city || "").trim().toLocaleLowerCase("en-US")}`;
  let venue = await Venue.findOne({ normalizedKey }).session(session);
  if (!venue) {
    venue = new Venue({
      _id: await nextId("venues", session),
      name,
      city,
      normalizedKey,
    });
    await venue.save({ session });
  }
  return venue._id;
}

function parseEventInput(body = {}) {
  const name = String(body.name || "").trim();
  const capacity = Number(body.capacity);
  const seatsPerRow = body.seatsPerRow === undefined ? 6 : Number(body.seatsPerRow);
  const categoryId = body.categoryId === undefined || body.categoryId === null || body.categoryId === ""
    ? null
    : Number(body.categoryId);
  const description = String(body.description || "").trim();
  const venue = String(body.venue || "").trim() || null;
  const city = String(body.city || "").trim() || null;
  const offerLabel = String(body.offerLabel || "").trim() || null;
  const rawPrice = body.pricePerSeat;
  const price = rawPrice === undefined || rawPrice === null || rawPrice === "" ? null : Number(rawPrice);
  const currency = String(body.currency || "INR").trim().toUpperCase();
  const rawStart = String(body.startsAt || "").trim();
  const startsAt = rawStart ? new Date(rawStart) : null;
  const rawEnd = String(body.endsAt || "").trim();
  const endsAt = rawEnd ? new Date(rawEnd) : null;
  const imageUrl = String(body.imageUrl || "").trim() || null;
  const seatingMode = body.seatingMode || "reserved";

  if (!name || name.length > 160 || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1000000) {
    return { error: "Enter an event name and capacity from 1 to 1,000,000." };
  }
  if (!Number.isSafeInteger(seatsPerRow) || seatsPerRow < 2 || seatsPerRow > 12) {
    return { error: "Seats per row must be a whole number from 2 to 12." };
  }
  if (categoryId !== null && (!Number.isSafeInteger(categoryId) || categoryId < 1)) {
    return { error: "Choose a valid event category." };
  }
  if (description.length > 10000 || (venue && venue.length > 200) || (city && city.length > 120)) {
    return { error: "Description, venue, or city is too long." };
  }
  if (offerLabel && offerLabel.length > 100) return { error: "Offer labels must be 100 characters or fewer." };
  if (price !== null && (!Number.isFinite(price) || price < 0 || price > 10000000)) {
    return { error: "Ticket price must be between 0 and 10,000,000." };
  }
  if (!/^[A-Z]{3}$/.test(currency)) return { error: "Currency must be a three-letter currency code." };
  if (startsAt && Number.isNaN(startsAt.getTime())) return { error: "Enter a valid event date and time." };
  if (endsAt && Number.isNaN(endsAt.getTime())) return { error: "Enter a valid event end date and time." };
  if (endsAt && !startsAt) return { error: "Set an event start date before its end date." };
  if (startsAt && endsAt && endsAt <= startsAt) return { error: "The event end time must be after its start time." };
  if (!["reserved", "general"].includes(seatingMode)) {
    return { error: "Choose assigned seating or general admission." };
  }
  if (imageUrl) {
    let validImageUrl = imageUrl.startsWith("/api/events/");
    try {
      validImageUrl ||= new URL(imageUrl).protocol === "https:";
    } catch {
      validImageUrl = false;
    }
    if (!validImageUrl || imageUrl.length > 2000) {
      return { error: "Poster URLs must use HTTPS or a SeatBook event poster path." };
    }
  }
  return {
    name,
    capacity,
    seatsPerRow,
    categoryId,
    description,
    imageUrl,
    venue,
    city,
    startsAt: startsAt || null,
    endsAt: endsAt || null,
    price: price === null ? null : mongoose.Types.Decimal128.fromString(String(price)),
    currency,
    seatingMode,
    offerLabel,
  };
}

function validEventStatus(status) {
  return ["draft", "published", "cancelled"].includes(status) ? status : null;
}

async function expireEventHolds(eventId, session, now = new Date()) {
  const expired = await Hold.find({
    eventId,
    status: "active",
    expiresAt: { $lte: now },
  }).select("_id").session(session);
  if (!expired.length) return 0;
  const holdIds = expired.map((hold) => hold._id);
  await Hold.updateMany(
    { _id: { $in: holdIds }, status: "active" },
    { $set: { status: "expired" } },
    { session },
  );
  await Seat.updateMany(
    { holdId: { $in: holdIds }, status: "held", active: true },
    { $set: { status: "released", active: false } },
    { session },
  );
  return expired.length;
}

async function reservationTotals(eventId, session, now = new Date()) {
  const activeHolds = await Hold.find({ eventId, status: "active", expiresAt: { $gt: now } })
    .select("seats").session(session);
  const confirmedBookings = await Booking.find({ eventId, status: "confirmed" })
    .select("seats").session(session);
  return {
    holds: activeHolds.reduce((sum, hold) => sum + hold.seats, 0),
    bookings: confirmedBookings.reduce((sum, booking) => sum + booking.seats, 0),
  };
}

function normalizeCity(value) {
  return String(value || "").trim().toLowerCase();
}

function parseUtcDate(value) {
  if (value === undefined || value === "") return { date: null };
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return { error: "Enter dates in YYYY-MM-DD format." };
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    return { error: "Enter a valid calendar date." };
  }
  return { date };
}

function nextUtcDate(date) {
  return new Date(date.getTime() + 24 * 60 * 60 * 1000);
}

function isSameUtcDate(value, date) {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date.toISOString().slice(0, 10);
}

function parseEventFilters(query) {
  let city = String(query.city || "").trim();
  if (!city || city.toLowerCase() === "all") city = null;
  if (city && city.length > 120) return { error: "City must be 120 characters or fewer." };

  let dateStart = null;
  let dateEnd = null;
  if (query.date !== undefined && query.date !== "") {
    const date = String(query.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Enter a valid event date." };
    dateStart = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(dateStart.getTime()) || dateStart.toISOString().slice(0, 10) !== date) {
      return { error: "Enter a valid event date." };
    }
    dateEnd = new Date(dateStart.getTime() + 24 * 60 * 60 * 1000);
  }
  return { city, dateStart, dateEnd };
}

async function fetchEvents({ includeUnpublished = false, eventId = null, city = null, dateStart = null, dateEnd = null } = {}) {
  await sweepExpiredHolds();
  return withTransaction(async (session) => {
    const filter = includeUnpublished ? {} : { status: "published" };
    if (eventId !== null) filter._id = eventId;
    if (city) filter.cityNormalized = normalizeCity(city);
    if (dateStart) filter.startsAt = { $gte: dateStart, $lt: dateEnd };
    const docs = await Event.find(filter).sort({ startsAt: 1, createdAt: -1 }).session(session).lean();
    const categoryIds = [...new Set(docs.map((event) => event.categoryId).filter(Number.isSafeInteger))];
    const organizerIds = [...new Set(docs.map((event) => event.organizerId).filter(Number.isSafeInteger))];
    const categories = await Category.find({ _id: { $in: categoryIds } }).session(session).lean();
    const users = await User.find({ _id: { $in: organizerIds } }).select("email").session(session).lean();
    const categoryById = new Map(categories.map((category) => [category._id, category]));
    const parentIds = [...new Set(categories.map((category) => category.parentId).filter(Number.isSafeInteger))];
    const parentCategories = await Category.find({ _id: { $in: parentIds } }).session(session).lean();
    const parentById = new Map(parentCategories.map((category) => [category._id, category]));
    const userById = new Map(users.map((user) => [user._id, user]));
    const now = new Date();
    const result = [];
    for (const event of docs) {
      const totals = await reservationTotals(event._id, session, now);
      const claimed = totals.holds + totals.bookings;
      const category = categoryById.get(event.categoryId);
      const parent = category && parentById.get(category.parentId);
      result.push({
        ...asPlainEvent(event),
        poster_url: event.posterData?.length ? `/api/events/${event._id}/poster` : event.imageUrl,
        organizer_email: userById.get(event.organizerId)?.email || null,
        category_slug: category?.slug || null,
        category_name: category?.name || null,
        parent_category_slug: parent?.slug || null,
        parent_category_name: parent?.name || null,
        available: event.capacity - claimed,
        booked_seats: totals.bookings,
      });
    }
    return result;
  });
}

async function buildReservation(item, eventById, categoryById, parentById, userById = null) {
  const event = eventById.get(item.eventId);
  const category = event && categoryById.get(event.categoryId);
  const parent = category && parentById.get(category.parentId);
  return {
    kind: item.kind,
    id: item._id,
    event_id: item.eventId,
    event_name: event?.name || "Event no longer available",
    ...(userById ? { user_email: userById.get(item.userId)?.email || "" } : {}),
    seats: item.seats,
    status: item.status,
    created_at: item.createdAt,
    expires_at: item.kind === "hold" ? item.expiresAt : null,
    idempotency_key: item.kind === "booking" ? item.idempotencyKey : null,
    city: item.kind === "booking" ? (item.city || event?.city || null) : (event?.city || null),
    starts_at: item.kind === "booking" ? (item.startsAt || event?.startsAt || null) : (event?.startsAt || null),
    ends_at: item.kind === "booking" ? (item.endsAt || event?.endsAt || null) : (event?.endsAt || null),
    booked_at: item.kind === "booking" ? item.createdAt : null,
    confirmation_id: item.kind === "booking" ? item.confirmationId : null,
    payment_status: item.kind === "booking" ? item.paymentStatus : null,
    payment_id: item.kind === "booking" ? item.paymentId : null,
    subtotal_minor: item.kind === "booking" ? item.subtotalMinor : null,
    tax_minor: item.kind === "booking" ? item.taxMinor : null,
    amount_minor: item.kind === "booking" ? item.amountMinor : null,
    currency: item.kind === "booking" ? item.currency : (event?.currency || "INR"),
    seating_mode: event?.seatingMode || "reserved",
    is_demo: event?.isDemo || false,
    category_id: event?.categoryId ?? null,
    category_slug: category?.slug || null,
    parent_category_slug: parent?.slug || null,
    poster_url: event?.posterData?.length ? `/api/events/${event._id}/poster` : (event?.imageUrl || null),
    seat_numbers: item.seatNumbers || [],
  };
}

async function reservationRows({ userId = null, admin = false } = {}) {
  const [holds, bookings] = await Promise.all([
    Hold.find(userId === null ? {} : { userId }).lean(),
    Booking.find(userId === null ? {} : { userId }).lean(),
  ]);
  const items = [
    ...holds.map((item) => ({ ...item, kind: "hold" })),
    ...bookings.map((item) => ({ ...item, kind: "booking" })),
  ];
  items.sort((a, b) => b.createdAt - a.createdAt);
  const eventIds = [...new Set(items.map((item) => item.eventId))];
  const events = await Event.find({ _id: { $in: eventIds } }).lean();
  const eventById = new Map(events.map((event) => [event._id, event]));
  const categoryIds = [...new Set(events.map((event) => event.categoryId).filter(Number.isSafeInteger))];
  const categories = await Category.find({ _id: { $in: categoryIds } }).lean();
  const categoryById = new Map(categories.map((category) => [category._id, category]));
  const parentIds = [...new Set(categories.map((category) => category.parentId).filter(Number.isSafeInteger))];
  const parents = await Category.find({ _id: { $in: parentIds } }).lean();
  const parentById = new Map(parents.map((category) => [category._id, category]));
  const userById = new Map();
  if (admin) {
    const userIds = [...new Set(items.map((item) => item.userId))];
    const users = await User.find({ _id: { $in: userIds } }).select("email").lean();
    users.forEach((user) => userById.set(user._id, user));
  }
  return Promise.all(items.map((item) => buildReservation(item, eventById, categoryById, parentById, admin ? userById : null)));
}

function getRazorpayConfig() {
  const keyId = process.env.RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || "";
  if (!keyId.startsWith("rzp_test_") || !keySecret || !webhookSecret) return null;
  return { keyId, keySecret, webhookSecret };
}

function calculatePaymentAmounts(event, seats) {
  if (!event.pricePerSeat) return { subtotalMinor: 0, taxMinor: 0, amountMinor: 0 };
  if (event.currency !== "INR") throw new Error("Online payments are currently available for INR ticket prices only.");
  const price = event.pricePerSeat.toString();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(price);
  if (!match) throw new Error("Ticket price must have no more than two decimal places.");
  const unitMinor = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  const subtotalMinor = unitMinor * seats;
  const taxMinor = Math.round(subtotalMinor * taxPercent / 100);
  const amountMinor = subtotalMinor + taxMinor;
  if (![subtotalMinor, taxMinor, amountMinor].every(Number.isSafeInteger)) {
    throw new Error("The calculated payment amount is too large.");
  }
  return { subtotalMinor, taxMinor, amountMinor };
}

function razorpayOrderResponse(payment, event, hold) {
  return {
    payment: {
      id: payment._id,
      status: payment.status,
      order_id: payment.orderId,
      amount: payment.amountMinor,
      subtotal: payment.subtotalMinor,
      tax: payment.taxMinor,
      currency: payment.currency,
      hold_id: hold?._id ?? payment.holdId,
      event_id: event?._id ?? payment.eventId,
      event_name: event?.name || "Event",
      city: event?.city || null,
      starts_at: event?.startsAt || null,
      ends_at: event?.endsAt || null,
      seat_numbers: hold?.seatNumbers || [],
      expires_at: hold?.expiresAt || null,
    },
    key_id: getRazorpayConfig()?.keyId || null,
  };
}

async function razorpayRequest(path, { method = "GET", body } = {}) {
  const config = getRazorpayConfig();
  if (!config) throw new Error("Razorpay test credentials and webhook secret are not configured.");
  const response = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64")}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Razorpay returned an invalid response.");
  }
  if (!response.ok) throw new Error("Razorpay could not process the payment request.");
  return result;
}

function safeHexEqual(actual, expected) {
  if (typeof actual !== "string" || !/^[0-9a-f]{64}$/i.test(actual)) return false;
  const actualBytes = Buffer.from(actual, "hex");
  const expectedBytes = Buffer.from(expected, "hex");
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

async function createRazorpayOrder(req, res, next) {
  const holdId = routeId(req.params.holdId);
  const idempotencyKey = String(req.get("Idempotency-Key") || "").trim();
  if (!holdId) return sendError(res, 404, "Hold not found.");
  if (!idempotencyKey || idempotencyKey.length > 200) {
    return sendError(res, 400, "A valid Idempotency-Key header is required.");
  }
  let paymentId;
  let shouldCreateOrder = false;
  try {
    const outcome = await withTransaction(async (session) => {
      const previousAttempt = await Payment.findOne({
        userId: req.user.id,
        idempotencyKey,
      }).session(session);
      if (previousAttempt) {
        if (previousAttempt.holdId !== holdId) {
          return { error: [409, "This idempotency key is already associated with another hold."] };
        }
        return previousAttempt.status === "pending"
          ? { payment: previousAttempt }
          : { error: [409, "This payment attempt cannot be reused. Start a new payment attempt."] };
      }

      const found = await Hold.findOne({ _id: holdId, userId: req.user.id }).select("eventId").session(session);
      if (!found) return { error: [404, "Hold not found."] };
      const event = await lockEvent(found.eventId, session);
      if (!event || event.status !== "published") return { error: [404, "Event not found."] };
      await expireEventHolds(event._id, session);
      const hold = await Hold.findOne({ _id: holdId, userId: req.user.id }).session(session);
      if (!hold || hold.status !== "active" || hold.expiresAt <= new Date()) {
        return { error: [409, "This hold has expired or is no longer active."] };
      }

      let amounts;
      try {
        amounts = calculatePaymentAmounts(event, hold.seats);
      } catch (error) {
        return { error: [400, error.message] };
      }
      if (!amounts.amountMinor) return { freeBooking: true };
      if (!getRazorpayConfig()) {
        return { error: [503, "Razorpay TEST mode is not configured. Add test API keys and a webhook secret."] };
      }

      const inProgress = await Payment.findOne({
        holdId,
        status: { $in: ["creating", "pending", "captured", "refund_required", "refunded", "refund_failed"] },
      }).sort({ createdAt: -1 }).session(session);
      if (inProgress) {
        if (inProgress.status === "pending") return { payment: inProgress };
        if (inProgress.status === "creating") return { error: [409, "A payment order is already being created. Retry shortly."] };
        return { error: [409, "This hold already has a completed payment attempt."] };
      }

      const payment = new Payment({
        _id: await nextId("payments", session),
        holdId,
        eventId: event._id,
        userId: req.user.id,
        idempotencyKey,
        status: "creating",
        ...amounts,
        currency: event.currency,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await payment.save({ session });
      return { payment, event, hold, create: true };
    });
    if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
    if (outcome.freeBooking) {
      return res.json({ free_booking: true });
    }

    paymentId = outcome.payment._id;
    if (!outcome.create) return res.json(razorpayOrderResponse(outcome.payment, null, null));
    shouldCreateOrder = true;
    const razorpayOrder = await razorpayRequest("/orders", {
      method: "POST",
      body: {
        amount: outcome.payment.amountMinor,
        currency: outcome.payment.currency,
        receipt: `seatbook_${outcome.payment._id}`,
        notes: {
          seatbook_payment_id: String(outcome.payment._id),
          seatbook_hold_id: String(holdId),
          seatbook_user_id: String(req.user.id),
        },
      },
    });
    if (
      typeof razorpayOrder.id !== "string" ||
      razorpayOrder.amount !== outcome.payment.amountMinor ||
      razorpayOrder.currency !== outcome.payment.currency
    ) {
      throw new Error("Razorpay returned an order with unexpected payment details.");
    }
    const updated = await Payment.findOneAndUpdate(
      { _id: paymentId, status: "creating" },
      { $set: { orderId: razorpayOrder.id, status: "pending", updatedAt: new Date() } },
      { new: true },
    );
    if (!updated) return sendError(res, 409, "The payment order could not be saved.");
    return res.status(201).json(razorpayOrderResponse(updated, outcome.event, outcome.hold));
  } catch (error) {
    if (shouldCreateOrder && paymentId) {
      await Payment.updateOne(
        { _id: paymentId, status: "creating" },
        { $set: { status: "failed", failureReason: "Order creation failed.", updatedAt: new Date() } },
      );
    }
    return next(error);
  }
}

async function finalizeCapturedPayment(paymentId, gatewayPayment) {
  return withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment || !payment.orderId) return { error: [404, "Payment attempt not found."] };
    if (
      gatewayPayment.order_id !== payment.orderId ||
      gatewayPayment.amount !== payment.amountMinor ||
      gatewayPayment.currency !== payment.currency ||
      gatewayPayment.status !== "captured" ||
      gatewayPayment.captured !== true
    ) {
      return { error: [409, "Razorpay payment details do not match this order."] };
    }
    if (payment.bookingId) {
      const existing = await Booking.findById(payment.bookingId).session(session);
      return existing ? { booking: await bookingResponse(existing, session), payment } : { error: [409, "Booking record is unavailable."] };
    }

    const event = await lockEvent(payment.eventId, session);
    const hold = await Hold.findOne({ _id: payment.holdId, userId: payment.userId }).session(session);
    const now = new Date();
    if (!event || !hold || hold.status !== "active" || hold.expiresAt <= now) {
      if (event) await expireEventHolds(event._id, session, now);
      payment.status = "refund_required";
      payment.gatewayPaymentId = gatewayPayment.id;
      payment.method = gatewayPayment.method || null;
      payment.paymentDate = gatewayPayment.created_at ? new Date(gatewayPayment.created_at * 1000) : now;
      payment.updatedAt = now;
      await payment.save({ session });
      return { refundRequired: true, payment };
    }

    const existingBooking = await Booking.findOne({ holdId: hold._id }).session(session);
    if (existingBooking) {
      payment.status = "refund_required";
      payment.gatewayPaymentId = gatewayPayment.id;
      payment.method = gatewayPayment.method || null;
      payment.paymentDate = gatewayPayment.created_at ? new Date(gatewayPayment.created_at * 1000) : now;
      payment.updatedAt = now;
      await payment.save({ session });
      return { refundRequired: true, payment };
    }

    const updatedHold = await Hold.updateOne(
      { _id: hold._id, userId: payment.userId, status: "active", expiresAt: { $gt: now } },
      { $set: { status: "confirmed" } },
      { session },
    );
    if (!updatedHold.modifiedCount) {
      await expireEventHolds(hold.eventId, session, now);
      payment.status = "refund_required";
      payment.gatewayPaymentId = gatewayPayment.id;
      payment.method = gatewayPayment.method || null;
      payment.paymentDate = gatewayPayment.created_at ? new Date(gatewayPayment.created_at * 1000) : now;
      payment.updatedAt = now;
      await payment.save({ session });
      return { refundRequired: true, payment };
    }

    const booking = new Booking({
      _id: await nextId("bookings", session),
      eventId: hold.eventId,
      userId: payment.userId,
      holdId: hold._id,
      seats: hold.seats,
      seatNumbers: hold.seatNumbers,
      city: event.city || null,
      startsAt: event.startsAt || null,
      endsAt: event.endsAt || null,
      idempotencyKey: `payment:${payment._id}`,
      status: "confirmed",
      paymentStatus: "paid",
      paymentId: payment._id,
      subtotalMinor: payment.subtotalMinor,
      taxMinor: payment.taxMinor,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      confirmationId: randomUUID(),
      createdAt: now,
    });
    await booking.save({ session });
    await Seat.updateMany(
      { holdId: hold._id, status: "held", active: true },
      { $set: { status: "booked", bookingId: booking._id } },
      { session },
    );
    payment.status = "captured";
    payment.bookingId = booking._id;
    payment.gatewayPaymentId = gatewayPayment.id;
    payment.method = gatewayPayment.method || null;
    payment.paymentDate = gatewayPayment.created_at ? new Date(gatewayPayment.created_at * 1000) : now;
    payment.updatedAt = now;
    await payment.save({ session });
    return { booking: await bookingResponse(booking, session), payment };
  });
}

async function refundExpiredPayment(payment) {
  if (!payment.gatewayPaymentId || !["refund_required", "refund_failed"].includes(payment.status)) return payment;
  try {
    const refund = await razorpayRequest(`/payments/${encodeURIComponent(payment.gatewayPaymentId)}/refund`, {
      method: "POST",
      body: {
        amount: payment.amountMinor,
        notes: { seatbook_payment_id: String(payment._id), seatbook_hold_id: String(payment.holdId) },
      },
    });
    return Payment.findOneAndUpdate(
      { _id: payment._id, status: { $in: ["refund_required", "refund_failed"] } },
      { $set: { status: "refunded", refundId: refund.id, updatedAt: new Date() } },
      { new: true },
    ).then(async (updated) => {
      if (updated?.bookingId) {
        await Booking.updateOne({ _id: updated.bookingId }, { $set: { paymentStatus: "refunded" } });
      }
      return updated;
    });
  } catch (error) {
    await Payment.updateOne(
      { _id: payment._id, status: "refund_required" },
      { $set: { status: "refund_failed", failureReason: "Automatic refund request failed.", updatedAt: new Date() } },
    );
    if (payment.bookingId) {
      await Booking.updateOne({ _id: payment.bookingId }, { $set: { paymentStatus: "refund_failed" } });
    }
    console.error("Could not refund a captured payment after its seat hold expired.", error);
    return Payment.findById(payment._id);
  }
}

async function verifyRazorpayPayment(req, res, next) {
  const paymentId = routeId(req.body?.paymentId);
  const orderId = String(req.body?.orderId || "");
  const gatewayPaymentId = String(req.body?.razorpayPaymentId || "");
  const signature = String(req.body?.razorpaySignature || "");
  if (!paymentId || !orderId || !gatewayPaymentId || !signature) {
    return sendError(res, 400, "Payment verification details are incomplete.");
  }
  const config = getRazorpayConfig();
  if (!config) return sendError(res, 503, "Razorpay TEST mode is not configured.");
  try {
    const payment = await Payment.findOne({ _id: paymentId, userId: req.user.id, orderId });
    if (!payment) return sendError(res, 404, "Payment order not found.");
    const expected = createHmac("sha256", config.keySecret).update(`${orderId}|${gatewayPaymentId}`).digest("hex");
    if (!safeHexEqual(signature, expected)) return sendError(res, 400, "Payment signature verification failed.");

    const gatewayPayment = await razorpayRequest(`/payments/${encodeURIComponent(gatewayPaymentId)}`);
    if (gatewayPayment.order_id !== orderId) return sendError(res, 409, "Payment does not belong to this order.");
    if (gatewayPayment.status !== "captured" || gatewayPayment.captured !== true) {
      if (gatewayPayment.status === "failed") {
        await Payment.updateOne(
          { _id: paymentId, userId: req.user.id, status: { $in: ["pending", "creating"] } },
          { $set: { status: "failed", gatewayPaymentId, failureReason: "Payment was not captured.", updatedAt: new Date() } },
        );
      }
      return sendError(res, 402, "Razorpay has not captured this payment. Your seats remain on hold until the timer expires.");
    }
    const outcome = await finalizeCapturedPayment(paymentId, gatewayPayment);
    if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
    if (outcome.refundRequired) {
      const refunded = await refundExpiredPayment(outcome.payment);
      return res.status(409).json({
        error: refunded?.status === "refunded"
          ? "The hold expired before payment verification. The captured payment has been refunded."
          : "The hold expired before payment verification. The payment is queued for refund.",
        payment_status: refunded?.status || "refund_required",
      });
    }
    return res.json({ booking: outcome.booking, payment: paymentSummary(outcome.payment) });
  } catch (error) {
    return next(error);
  }
}

async function handleRazorpayWebhook(req, res, next) {
  const config = getRazorpayConfig();
  if (!config) return sendError(res, 503, "Razorpay webhook verification is not configured.");
  if (!Buffer.isBuffer(req.body)) return sendError(res, 400, "A raw Razorpay webhook body is required.");
  const signature = req.get("X-Razorpay-Signature") || "";
  const expected = createHmac("sha256", config.webhookSecret).update(req.body).digest("hex");
  if (!safeHexEqual(signature, expected)) return sendError(res, 400, "Razorpay webhook signature verification failed.");

  let payload;
  try {
    payload = JSON.parse(req.body.toString("utf8"));
  } catch {
    return sendError(res, 400, "Razorpay webhook payload is invalid.");
  }
  try {
    const gatewayPayment = payload?.payload?.payment?.entity;
    if (!gatewayPayment?.order_id || !gatewayPayment?.id) return res.json({ received: true });
    const payment = await Payment.findOne({ orderId: gatewayPayment.order_id });
    if (!payment) return sendError(res, 404, "Payment order not found.");
    if (payload.event === "payment.captured") {
      const outcome = await finalizeCapturedPayment(payment._id, gatewayPayment);
      if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
      if (outcome.refundRequired) await refundExpiredPayment(outcome.payment);
    } else if (payload.event === "payment.failed" && !payment.bookingId) {
      await Payment.updateOne(
        { _id: payment._id, status: { $in: ["creating", "pending"] } },
        {
          $set: {
            status: "failed",
            gatewayPaymentId: gatewayPayment.id,
            failureReason: String(payload?.payload?.payment?.entity?.error_description || "Payment failed.").slice(0, 250),
            updatedAt: new Date(),
          },
        },
      );
    }
    return res.json({ received: true });
  } catch (error) {
    return next(error);
  }
}

function paymentSummary(payment, event = null) {
  return {
    id: payment._id,
    booking_id: payment.bookingId,
    hold_id: payment.holdId,
    event_id: payment.eventId,
    event_name: event?.name || null,
    city: event?.city || null,
    event_date: event?.startsAt || null,
    order_id: payment.orderId,
    payment_id: payment.gatewayPaymentId,
    method: payment.method,
    refund_id: payment.refundId,
    status: payment.status,
    amount_minor: payment.amountMinor,
    subtotal_minor: payment.subtotalMinor,
    tax_minor: payment.taxMinor,
    currency: payment.currency,
    payment_date: payment.paymentDate,
    booking_date: payment.createdAt,
  };
}

async function sweepExpiredHolds() {
  const eventIds = await Hold.distinct("eventId", { status: "active", expiresAt: { $lte: new Date() } });
  let count = 0;
  for (const eventId of eventIds) {
    count += await withTransaction(async (session) => {
      const event = await lockEvent(eventId, session);
      if (!event) return 0;
      return expireEventHolds(eventId, session);
    });
  }
  return count;
}

app.post("/api/auth/signup", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || password.length > 200) {
    return sendError(res, 400, "Enter a valid email and a password of 8 to 200 characters.");
  }
  try {
    const user = new User({
      _id: await nextId("users"),
      email,
      passwordHash: await bcrypt.hash(password, 12),
    });
    await user.save();
    setSession(res, user);
    return res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    if (isDuplicateKey(error)) return sendError(res, 409, "An account with that email already exists.");
    return next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  try {
    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return sendError(res, 401, "Email or password is incorrect.");
    }
    setSession(res, user);
    return res.json({ user: publicUser(user) });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/logout", (_req, res) => {
  res.clearCookie(cookieName, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
  return res.status(204).end();
});

app.get("/api/auth/me", authenticate, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return sendError(res, 401, "Session expired. Please sign in again.");
    return res.json({ user: publicUser(user) });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/events", authenticate, async (req, res, next) => {
  const parsed = parseEventInput(req.body);
  if (parsed.error) return sendError(res, 400, parsed.error);
  try {
    if (parsed.categoryId !== null && !(await Category.exists({ _id: parsed.categoryId }))) {
      return sendError(res, 400, "Choose a valid event category.");
    }
    const venueId = await withTransaction(async (session) => {
      return ensureVenue(parsed.venue, parsed.city, session);
    });
    const event = new Event({
      _id: await nextId("events"),
      organizerId: req.user.id,
      ...eventFields(parsed),
      venueId,
    });
    await event.save();
    return res.status(201).json({ event: { ...asPlainEvent(event), available: parsed.capacity } });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/categories", authenticate, async (_req, res, next) => {
  try {
    const categories = await Category.find().sort({ sortOrder: 1, name: 1 }).lean();
    const byId = new Map(categories.map((category) => [category._id, category]));
    return res.json({
      categories: categories.map((category) => {
        const parent = byId.get(category.parentId);
        return {
          id: category._id,
          slug: category.slug,
          name: category.name,
          parent_id: category.parentId,
          parent_slug: parent?.slug || null,
          parent_name: parent?.name || null,
          sort_order: category.sortOrder,
        };
      }),
    });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/admin/events", authenticate, requireAdmin, async (_req, res, next) => {
  try {
    return res.json({ events: await fetchEvents({ includeUnpublished: true }) });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/admin/events", authenticate, requireAdmin, async (req, res, next) => {
  const parsed = parseEventInput(req.body);
  if (parsed.error) return sendError(res, 400, parsed.error);
  const status = validEventStatus(req.body?.status);
  if (!status) return sendError(res, 400, "Choose draft, published, or cancelled.");
  try {
    if (parsed.categoryId !== null && !(await Category.exists({ _id: parsed.categoryId }))) {
      return sendError(res, 400, "Choose a valid event category.");
    }
    const created = await withTransaction(async (session) => {
      const venueId = await ensureVenue(parsed.venue, parsed.city, session);
      const event = new Event({
        _id: await nextId("events", session),
        organizerId: req.user.id,
        ...eventFields(parsed),
        venueId,
        status,
        isDemo: req.body?.isDemo === true,
        featured: req.body?.featured === true,
      });
      await event.save({ session });
      return event;
    });
    return res.status(201).json({ event: { id: created._id, name: created.name, status: created.status } });
  } catch (error) {
    return next(error);
  }
});

app.patch("/api/admin/events/:eventId", authenticate, requireAdmin, async (req, res, next) => {
  const eventId = routeId(req.params.eventId);
  if (!eventId) return sendError(res, 404, "Event not found.");
  const parsed = parseEventInput(req.body);
  if (parsed.error) return sendError(res, 400, parsed.error);
  const status = validEventStatus(req.body?.status);
  if (!status) return sendError(res, 400, "Choose draft, published, or cancelled.");
  try {
    if (parsed.categoryId !== null && !(await Category.exists({ _id: parsed.categoryId }))) {
      return sendError(res, 400, "Choose a valid event category.");
    }
    const result = await withTransaction(async (session) => {
      const event = await lockEvent(eventId, session);
      if (!event) return { error: [404, "Event not found."] };
      const now = new Date();
      await expireEventHolds(eventId, session, now);
      const totals = await reservationTotals(eventId, session, now);
      if (parsed.capacity < totals.holds + totals.bookings) {
        return { error: [409, "Capacity cannot be lower than active holds and confirmed bookings."] };
      }
      if (parsed.seatsPerRow !== event.seatsPerRow && await Seat.exists({ eventId, active: true }).session(session)) {
        return { error: [409, "Seats per row cannot change while the event has active reservations."] };
      }
      const venueId = await ensureVenue(parsed.venue, parsed.city, session);
      Object.assign(event, eventFields(parsed), {
        venueId,
        status,
        isDemo: req.body?.isDemo === true,
        demoKey: req.body?.isDemo === true ? event.demoKey : null,
        featured: req.body?.featured === true,
      });
      await event.save({ session });
      return { event: { id: event._id, name: event.name, status: event.status } };
    });
    if (result.error) return sendError(res, result.error[0], result.error[1]);
    return res.json({ event: result.event });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/admin/events/:eventId", authenticate, requireAdmin, async (req, res, next) => {
  const eventId = routeId(req.params.eventId);
  if (!eventId) return sendError(res, 404, "Event not found.");
  try {
    const result = await withTransaction(async (session) => {
      const event = await lockEvent(eventId, session);
      if (!event) return { error: [404, "Event not found."] };
      const now = new Date();
      await expireEventHolds(eventId, session, now);
      const totals = await reservationTotals(eventId, session, now);
      if (totals.holds + totals.bookings) {
        return { error: [409, "Cancel active holds and bookings before removing this event."] };
      }
      event.status = "cancelled";
      await event.save({ session });
      return {};
    });
    if (result.error) return sendError(res, result.error[0], result.error[1]);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.put("/api/admin/events/:eventId/poster", authenticate, requireAdmin, express.raw({ type: "image/*", limit: "5mb" }), async (req, res, next) => {
  const mime = req.get("Content-Type")?.split(";")[0].toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(mime) || !Buffer.isBuffer(req.body) || !req.body.length) {
    return sendError(res, 400, "Upload a non-empty JPEG, PNG, or WebP poster.");
  }
  try {
    const eventId = routeId(req.params.eventId);
    const result = await Event.updateOne({ _id: eventId }, { $set: { posterData: req.body, posterMime: mime } });
    if (!eventId || !result.matchedCount) return sendError(res, 404, "Event not found.");
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.get("/api/admin/bookings", authenticate, requireAdmin, async (_req, res, next) => {
  try {
    const eventDate = parseUtcDate(_req.query.eventDate);
    const bookingDate = parseUtcDate(_req.query.bookingDate);
    if (eventDate.error || bookingDate.error) {
      return sendError(res, 400, eventDate.error || bookingDate.error);
    }
    let reservations = await reservationRows({ admin: true });
    if (eventDate.date) {
      reservations = reservations.filter((item) => item.starts_at && isSameUtcDate(item.starts_at, eventDate.date));
    }
    if (bookingDate.date) {
      reservations = reservations.filter((item) => isSameUtcDate(item.booked_at || item.created_at, bookingDate.date));
    }
    return res.json({ reservations });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/admin/payments", authenticate, requireAdmin, async (req, res, next) => {
  const eventDate = parseUtcDate(req.query.eventDate);
  const bookingDate = parseUtcDate(req.query.bookingDate);
  const status = String(req.query.status || "");
  const paymentStatuses = ["creating", "pending", "failed", "captured", "refund_required", "refunded", "refund_failed"];
  if (eventDate.error || bookingDate.error) return sendError(res, 400, eventDate.error || bookingDate.error);
  if (status && !paymentStatuses.includes(status)) return sendError(res, 400, "Choose a valid payment status.");
  try {
    let paymentFilter = status ? { status } : {};
    if (bookingDate.date) {
      paymentFilter.createdAt = { $gte: bookingDate.date, $lt: nextUtcDate(bookingDate.date) };
    }
    if (eventDate.date) {
      const eventIds = await Event.distinct("_id", {
        startsAt: { $gte: eventDate.date, $lt: nextUtcDate(eventDate.date) },
      });
      paymentFilter.eventId = { $in: eventIds };
    }
    const payments = await Payment.find(paymentFilter).sort({ createdAt: -1 }).lean();
    const events = await Event.find({ _id: { $in: [...new Set(payments.map((item) => item.eventId))] } })
      .select("_id name city startsAt").lean();
    const eventById = new Map(events.map((event) => [event._id, event]));
    const rows = payments.map((payment) => paymentSummary(payment, eventById.get(payment.eventId)));
    const paidPayments = payments.filter((item) => ["captured", "refund_failed"].includes(item.status));
    const paidBookingIds = paidPayments.filter((item) => item.bookingId).map((item) => item.bookingId);
    const confirmedBookings = paidBookingIds.length
      ? await Booking.find({ _id: { $in: paidBookingIds }, status: "confirmed" }).select("seats amountMinor").lean()
      : [];
    return res.json({
      payments: rows,
      summary: {
        revenue_minor: paidPayments.reduce((sum, item) => sum + item.amountMinor, 0),
        tickets_sold: confirmedBookings.reduce((sum, item) => sum + item.seats, 0),
        successful: rows.filter((item) => item.status === "captured").length,
        pending: rows.filter((item) => ["creating", "pending"].includes(item.status)).length,
        failed: rows.filter((item) => item.status === "failed").length,
      },
    });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/admin/bookings/:bookingId/cancel", authenticate, requireAdmin, async (req, res, next) => {
  const bookingId = routeId(req.params.bookingId);
  if (!bookingId) return sendError(res, 404, "Booking not found.");
  try {
    const result = await withTransaction(async (session) => {
      const booking = await Booking.findById(bookingId).session(session);
      if (!booking) return { error: [404, "Booking not found."] };
      await lockEvent(booking.eventId, session);
      await Booking.updateOne({ _id: bookingId, status: "confirmed" }, { $set: { status: "cancelled" } }, { session });
      await Seat.updateMany(
        { bookingId, status: "booked", active: true },
        { $set: { status: "released", active: false } },
        { session },
      );
      let paymentId = null;
      if (booking.paymentId) {
        const payment = await Payment.findById(booking.paymentId).session(session);
        if (payment?.status === "captured") {
          payment.status = "refund_required";
          payment.updatedAt = new Date();
          await payment.save({ session });
          paymentId = payment._id;
        }
      }
      return { paymentId };
    });
    if (result.error) return sendError(res, result.error[0], result.error[1]);
    if (result.paymentId) await refundExpiredPayment(await Payment.findById(result.paymentId));
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.get("/api/events", authenticate, async (_req, res, next) => {
  const filters = parseEventFilters(_req.query);
  if (filters.error) return sendError(res, 400, filters.error);
  try {
    return res.json({ events: await fetchEvents(filters) });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/events/:eventId/dates", authenticate, async (req, res, next) => {
  const eventId = routeId(req.params.eventId);
  if (!eventId) return sendError(res, 404, "Event not found.");
  try {
    const event = await Event.findOne({ _id: eventId, status: "published" })
      .select("city cityNormalized startsAt endsAt").lean();
    if (!event) return sendError(res, 404, "Event not found.");
    if (req.query.city && normalizeCity(req.query.city) !== event.cityNormalized) {
      return res.json({ dates: [] });
    }
    return res.json({
      dates: event.startsAt ? [{
        event_date: event.startsAt.toISOString().slice(0, 10),
        starts_at: event.startsAt,
        ends_at: event.endsAt,
      }] : [],
    });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/payments/config", authenticate, (_req, res) => {
  const config = getRazorpayConfig();
  return res.json({
    enabled: Boolean(config),
    key_id: config?.keyId || null,
    currency: "INR",
    tax_percent: taxPercent,
    mode: "test",
  });
});

app.post("/api/holds/:holdId/payments/order", authenticate, createRazorpayOrder);
app.post("/api/payments/verify", authenticate, verifyRazorpayPayment);

app.get("/api/me/payments", authenticate, async (req, res, next) => {
  try {
    const payments = await Payment.find({ userId: req.user.id }).sort({ createdAt: -1 }).lean();
    const events = await Event.find({ _id: { $in: [...new Set(payments.map((item) => item.eventId))] } })
      .select("_id name city startsAt").lean();
    const eventById = new Map(events.map((event) => [event._id, event]));
    return res.json({ payments: payments.map((payment) => paymentSummary(payment, eventById.get(payment.eventId))) });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/events/:eventId/poster", authenticate, async (req, res, next) => {
  try {
    const eventId = routeId(req.params.eventId);
    const event = eventId && await Event.findOne({ _id: eventId, status: "published" }).select("posterData posterMime");
    if (!event?.posterData?.length) return sendError(res, 404, "Event poster not found.");
    res.set("Content-Type", event.posterMime);
    res.set("Cache-Control", "private, max-age=300");
    return res.send(event.posterData);
  } catch (error) {
    return next(error);
  }
});

app.get("/api/events/:eventId", authenticate, async (req, res, next) => {
  try {
    const eventId = routeId(req.params.eventId);
    const events = eventId ? await fetchEvents({ eventId }) : [];
    if (!events[0]) return sendError(res, 404, "Event not found.");
    return res.json({ event: events[0] });
  } catch (error) {
    return next(error);
  }
});

async function getSeatMap(req, res, next) {
  const eventId = routeId(req.params.eventId);
  if (!eventId) return sendError(res, 404, "Event not found.");
  const page = req.query.page === undefined ? 0 : Number(req.query.page);
  if (!Number.isSafeInteger(page) || page < 0) {
    return sendError(res, 400, "Seat map page must be a non-negative whole number.");
  }
  try {
    const result = await withTransaction(async (session) => {
      const event = await lockEvent(eventId, session);
      if (!event || event.status !== "published") return { error: [404, "Event not found."] };
      const now = new Date();
      await expireEventHolds(eventId, session, now);
      const totals = await reservationTotals(eventId, session, now);
      const seatsClaimed = await Seat.countDocuments({ eventId, active: true }).session(session);
      if (totals.holds + totals.bookings !== seatsClaimed) {
        throw new Error(`Seat claims do not reconcile with reservations for event ${eventId}.`);
      }
      const rowsPerPage = 20;
      const seatsPerPage = rowsPerPage * event.seatsPerRow;
      const pageCount = Math.max(1, Math.ceil(event.capacity / seatsPerPage));
      if (page >= pageCount) return { error: [400, "Seat map page is outside this event."] };
      const pageStart = page * seatsPerPage;
      const pageEnd = Math.min(event.capacity, pageStart + seatsPerPage);
      const claims = await Seat.find({
        eventId,
        seatIndex: { $gte: pageStart, $lt: pageEnd },
        active: true,
      }).select("seatIndex status").session(session).lean();
      const statusByIndex = new Map(claims.map((claim) => [claim.seatIndex, claim.status]));
      return {
        event: {
          id: event._id,
          name: event.name,
          capacity: event.capacity,
          seats_per_row: event.seatsPerRow,
          status: event.status,
          available: event.capacity - seatsClaimed,
        },
        page,
        pageCount,
        seats: Array.from({ length: pageEnd - pageStart }, (_, offset) => {
          const index = pageStart + offset;
          const label = seatLabel(index, event.seatsPerRow);
          return {
            index,
            label,
            row: label.match(/^[A-Z]+/)[0],
            number: (index % event.seatsPerRow) + 1,
            status: statusByIndex.get(index) || "available",
          };
        }),
      };
    });
    if (result.error) return sendError(res, result.error[0], result.error[1]);
    return res.json(result);
  } catch (error) {
    return next(error);
  }
}

app.get("/api/events/:eventId/seats", authenticate, getSeatMap);
app.get("/api/seats/:eventId", authenticate, getSeatMap);

app.post("/api/events/:eventId/holds", authenticate, async (req, res, next) => {
  const eventId = routeId(req.params.eventId);
  const seats = Number(req.body?.seats);
  if (!eventId) return sendError(res, 404, "Event not found.");
  if (!Number.isSafeInteger(seats) || seats < 1 || seats > 1000000) {
    return sendError(res, 400, "Seats must be a positive whole number.");
  }
  const requestedLabels = req.body?.seatNumbers;
  if (
    requestedLabels !== undefined &&
    (!Array.isArray(requestedLabels) ||
      requestedLabels.length !== seats ||
      requestedLabels.some((label) => typeof label !== "string") ||
      new Set(requestedLabels).size !== requestedLabels.length)
  ) {
    return sendError(res, 400, "Choose a unique seat number for each seat.");
  }
  try {
    const outcome = await withTransaction(async (session) => {
      const event = await lockEvent(eventId, session);
      if (!event || event.status !== "published") return { error: [404, "Event not found."] };
      const now = new Date();
      await expireEventHolds(eventId, session, now);
      const totals = await reservationTotals(eventId, session, now);
      if (event.capacity - totals.holds - totals.bookings < seats) {
        return { error: [409, "Not enough seats are available."] };
      }
      const activeSeats = await Seat.find({ eventId, active: true }).select("seatIndex").session(session).lean();
      const activeByIndex = new Set(activeSeats.map((seat) => seat.seatIndex));
      let seatIndices;
      if (requestedLabels !== undefined) {
        seatIndices = requestedLabels.map((label) => seatIndexFromLabel(label, event.seatsPerRow, event.capacity));
        if (seatIndices.some((index) => index === null)) {
          return { error: [400, "One or more selected seat numbers are invalid for this event."] };
        }
        if (seatIndices.some((index) => activeByIndex.has(index))) {
          return { error: [409, "One or more selected seats are no longer available."] };
        }
      } else {
        seatIndices = [];
        for (let index = 0; index < event.capacity && seatIndices.length < seats; index += 1) {
          if (!activeByIndex.has(index)) seatIndices.push(index);
        }
        if (seatIndices.length !== seats) return { error: [409, "Not enough seats are available."] };
      }
      const labels = seatIndices.map((index) => seatLabel(index, event.seatsPerRow));
      const hold = new Hold({
        _id: await nextId("seatHolds", session),
        eventId,
        userId: req.user.id,
        seats,
        seatNumbers: labels,
        status: "active",
        createdAt: now,
        expiresAt: new Date(now.getTime() + holdTtlSeconds * 1000),
      });
      await hold.save({ session });
      const seatClaimIds = [];
      for (let index = 0; index < seatIndices.length; index += 1) {
        seatClaimIds.push(await nextId("seats", session));
      }
      await Seat.insertMany(seatIndices.map((seatIndex, index) => ({
        _id: seatClaimIds[index],
        eventId,
        seatIndex,
        seatLabel: labels[index],
        holdId: hold._id,
        status: "held",
        active: true,
        createdAt: now,
      })), { session });
      return { hold: holdResponse(hold) };
    });
    if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
    return res.status(201).json({ hold: outcome.hold });
  } catch (error) {
    if (isDuplicateKey(error)) return sendError(res, 409, "One or more selected seats are no longer available.");
    return next(error);
  }
});

async function confirmHold(req, res, next, holdId) {
  const key = String(req.get("Idempotency-Key") || "").trim();
  if (!key || key.length > 200) return sendError(res, 400, "A valid Idempotency-Key header is required.");
  if (!holdId) return sendError(res, 404, "Hold not found.");
  try {
    const outcome = await withTransaction(async (session) => {
      const prior = await Booking.findOne({ userId: req.user.id, idempotencyKey: key }).session(session);
      if (prior) return { booking: await bookingResponse(prior, session) };
      const found = await Hold.findOne({ _id: holdId, userId: req.user.id }).select("eventId").session(session);
      if (!found) return { error: [404, "Hold not found."] };
      const event = await lockEvent(found.eventId, session);
      if (!event) return { error: [404, "Hold not found."] };
      await expireEventHolds(event._id, session);
      const hold = await Hold.findOne({ _id: holdId, userId: req.user.id }).session(session);
      const amounts = calculatePaymentAmounts(event, hold.seats);
      if (amounts.amountMinor > 0) return { error: [402, "Complete payment before confirming this booking."] };
      if (hold.status === "confirmed") {
        const existing = await Booking.findOne({ holdId: hold._id, userId: req.user.id }).session(session);
        if (existing) return { booking: await bookingResponse(existing, session) };
      }
      if (hold.status !== "active") return { error: [409, "This hold has expired or is no longer active."] };
      const now = new Date();
      const confirmed = await Hold.updateOne(
        { _id: hold._id, userId: req.user.id, status: "active", expiresAt: { $gt: now } },
        { $set: { status: "confirmed" } },
        { session },
      );
      if (!confirmed.modifiedCount) {
        await expireEventHolds(hold.eventId, session, now);
        return { error: [409, "This hold has expired or is no longer active."] };
      }
      const booking = new Booking({
        _id: await nextId("bookings", session),
        eventId: hold.eventId,
        userId: req.user.id,
        holdId: hold._id,
        seats: hold.seats,
        seatNumbers: hold.seatNumbers,
        city: event.city || null,
        startsAt: event.startsAt || null,
        endsAt: event.endsAt || null,
        idempotencyKey: key,
        status: "confirmed",
        paymentStatus: "not_required",
        subtotalMinor: 0,
        taxMinor: 0,
        amountMinor: 0,
        currency: event.currency || "INR",
        confirmationId: randomUUID(),
        createdAt: now,
      });
      await booking.save({ session });
      await Seat.updateMany(
        { holdId: hold._id, status: "held", active: true },
        { $set: { status: "booked", bookingId: booking._id } },
        { session },
      );
      return { booking: await bookingResponse(booking, session) };
    });
    if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
    return res.status(200).json({ booking: outcome.booking });
  } catch (error) {
    if (isDuplicateKey(error)) {
      try {
        const booking = await Booking.findOne({ userId: req.user.id, idempotencyKey: key });
        if (booking) return res.json({ booking: await bookingResponse(booking) });
      } catch (lookupError) {
        return next(lookupError);
      }
    }
    return next(error);
  }
}

app.post("/api/holds/:holdId/confirm", authenticate, (req, res, next) =>
  confirmHold(req, res, next, routeId(req.params.holdId)));
app.post("/api/bookings/confirm", authenticate, (req, res, next) =>
  confirmHold(req, res, next, routeId(req.body?.holdId)));

app.get("/api/bookings/:bookingId", authenticate, async (req, res, next) => {
  const bookingId = routeId(req.params.bookingId);
  if (!bookingId) return sendError(res, 404, "Booking not found.");
  try {
    const booking = await Booking.findOne({ _id: bookingId, userId: req.user.id });
    if (!booking) return sendError(res, 404, "Booking not found.");
    return res.json({ booking: await bookingResponse(booking) });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/holds/:holdId", authenticate, async (req, res, next) => {
  const holdId = routeId(req.params.holdId);
  if (!holdId) return sendError(res, 404, "Hold not found.");
  try {
    const outcome = await withTransaction(async (session) => {
      const found = await Hold.findOne({ _id: holdId, userId: req.user.id }).select("eventId").session(session);
      if (!found) return { error: [404, "Hold not found."] };
      await lockEvent(found.eventId, session);
      const hold = await Hold.findOne({ _id: holdId, userId: req.user.id }).session(session);
      if (hold.status === "active") {
        hold.status = hold.expiresAt <= new Date() ? "expired" : "cancelled";
        await hold.save({ session });
        await Seat.updateMany(
          { holdId, status: "held", active: true },
          { $set: { status: "released", active: false } },
          { session },
        );
      }
      return {};
    });
    if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/bookings/:bookingId", authenticate, async (req, res, next) => {
  const bookingId = routeId(req.params.bookingId);
  if (!bookingId) return sendError(res, 404, "Booking not found.");
  try {
    const outcome = await withTransaction(async (session) => {
      const found = await Booking.findOne({ _id: bookingId, userId: req.user.id }).select("eventId").session(session);
      if (!found) return { error: [404, "Booking not found."] };
      await lockEvent(found.eventId, session);
      const booking = await Booking.findOne({ _id: bookingId, userId: req.user.id }).session(session);
      if (booking.status === "confirmed") {
        booking.status = "cancelled";
        await booking.save({ session });
      }
      await Seat.updateMany(
        { bookingId, status: "booked", active: true },
        { $set: { status: "released", active: false } },
        { session },
      );
      let paymentId = null;
      if (booking.paymentId) {
        const payment = await Payment.findById(booking.paymentId).session(session);
        if (payment?.status === "captured") {
          payment.status = "refund_required";
          payment.updatedAt = new Date();
          await payment.save({ session });
          paymentId = payment._id;
        }
      }
      return { paymentId };
    });
    if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
    if (outcome.paymentId) await refundExpiredPayment(await Payment.findById(outcome.paymentId));
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.get("/api/me/reservations", authenticate, async (req, res, next) => {
  try {
    const eventIds = await Hold.distinct("eventId", { userId: req.user.id, status: "active", expiresAt: { $lte: new Date() } });
    for (const eventId of eventIds) {
      await withTransaction(async (session) => {
        await lockEvent(eventId, session);
        await expireEventHolds(eventId, session);
      });
    }
    const [reservations, serverTime] = await Promise.all([
      reservationRows({ userId: req.user.id }),
      Promise.resolve(new Date()),
    ]);
    return res.json({ reservations, server_time: serverTime });
  } catch (error) {
    return next(error);
  }
});

const publicDirectory = fileURLToPath(new URL("../public", import.meta.url));
app.use(express.static(publicDirectory));
app.get("*", (_req, res) => res.sendFile(fileURLToPath(new URL("../public/index.html", import.meta.url))));

app.use((error, _req, res, _next) => {
  console.error(error);
  if (res.headersSent) return;
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  const message = status === 413 ? "The uploaded poster must be 5 MB or smaller." : "An unexpected server error occurred.";
  return res.status(status).json({ error: message });
});

function eventFields(parsed) {
  return {
    name: parsed.name,
    capacity: parsed.capacity,
    seatsPerRow: parsed.seatsPerRow,
    categoryId: parsed.categoryId,
    description: parsed.description,
    imageUrl: parsed.imageUrl,
    venue: parsed.venue,
    city: parsed.city,
    cityNormalized: normalizeCity(parsed.city) || null,
    startsAt: parsed.startsAt,
    endsAt: parsed.endsAt,
    pricePerSeat: parsed.price,
    currency: parsed.currency,
    seatingMode: parsed.seatingMode,
    offerLabel: parsed.offerLabel,
  };
}

function holdResponse(hold) {
  return {
    id: hold._id,
    event_id: hold.eventId,
    seats: hold.seats,
    status: hold.status,
    created_at: hold.createdAt,
    expires_at: hold.expiresAt,
    seat_numbers: hold.seatNumbers,
  };
}

async function bookingResponse(booking, session = null) {
  const eventQuery = Event.findById(booking.eventId).select("name city startsAt endsAt");
  if (session) eventQuery.session(session);
  const event = await eventQuery;
  return {
    id: booking._id,
    event_id: booking.eventId,
    seats: booking.seats,
    status: booking.status,
    created_at: booking.createdAt,
    event_name: event?.name || "Event",
    city: booking.city || event?.city || null,
    starts_at: booking.startsAt || event?.startsAt || null,
    ends_at: booking.endsAt || event?.endsAt || null,
    booked_at: booking.createdAt,
    confirmation_id: booking.confirmationId,
    payment_status: booking.paymentStatus,
    payment_id: booking.paymentId,
    subtotal_minor: booking.subtotalMinor,
    tax_minor: booking.taxMinor,
    amount_minor: booking.amountMinor,
    currency: booking.currency,
    seat_numbers: booking.seatNumbers,
  };
}

async function initializeServer() {
  await connectDatabase();
  const server = app.listen(port, () => console.log(`Seatbook listening on port ${port}`));
  let expirySweepRunning = false;
  const expirySweep = setInterval(async () => {
    if (expirySweepRunning) return;
    expirySweepRunning = true;
    try {
      await sweepExpiredHolds();
    } catch (error) {
      console.error("Could not release expired seat holds.", error);
    } finally {
      expirySweepRunning = false;
    }
  }, 1000);
  expirySweep.unref();
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(async () => {
      clearInterval(expirySweep);
      await closeDatabase();
      process.exit(0);
    }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  initializeServer().catch((error) => {
    console.error("Could not start Seatbook.", error);
    process.exitCode = 1;
  });
}

export { app, sweepExpiredHolds };
