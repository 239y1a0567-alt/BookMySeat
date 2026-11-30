import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pool, inTransaction } from "./db.js";

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be set to at least 32 characters");
}

const app = express();
const port = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);
const holdTtlSeconds = Number(process.env.HOLD_TTL_SECONDS || 120);
const cookieName = "seatbook_token";

if (!Number.isInteger(holdTtlSeconds) || holdTtlSeconds < 1 || holdTtlSeconds > 86400) {
  throw new Error("HOLD_TTL_SECONDS must be an integer between 1 and 86400");
}

app.disable("x-powered-by");
app.use(express.json({ limit: "16kb" }));

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function authenticate(req, res, next) {
  const token = req.cookies?.[cookieName] || req.headers.authorization?.replace(/^Bearer /i, "");
  if (!token) return sendError(res, 401, "Sign in required.");
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    return sendError(res, 401, "Session expired. Please sign in again.");
  }
}

// Parse only our own cookie without adding another runtime dependency.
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

app.post("/api/auth/signup", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || password.length > 200) {
    return sendError(res, 400, "Enter a valid email and a password of 8 to 200 characters.");
  }
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const { rows } = await pool.query(
      "INSERT INTO users(email, password_hash) VALUES ($1, $2) RETURNING id, email",
      [email, passwordHash],
    );
    setSession(res, rows[0]);
    return res.status(201).json({ user: rows[0] });
  } catch (error) {
    if (error.code === "23505") return sendError(res, 409, "An account with that email already exists.");
    return next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  try {
    const { rows } = await pool.query(
      "SELECT id, email, password_hash FROM users WHERE email = $1",
      [email],
    );
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return sendError(res, 401, "Email or password is incorrect.");
    }
    setSession(res, user);
    return res.json({ user: { id: user.id, email: user.email } });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/logout", (_req, res) => {
  res.clearCookie(cookieName, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
  res.status(204).end();
});

app.get("/api/auth/me", authenticate, (req, res) => {
  res.json({ user: { id: req.user.id, email: req.user.email } });
});

app.post("/api/events", authenticate, async (req, res, next) => {
  const name = String(req.body?.name || "").trim();
  const capacity = Number(req.body?.capacity);
  if (!name || name.length > 160 || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1000000) {
    return sendError(res, 400, "Enter an event name and capacity from 1 to 1,000,000.");
  }
  try {
    const { rows } = await pool.query(
      "INSERT INTO events(organizer_id, name, capacity) VALUES ($1, $2, $3) RETURNING id, name, capacity, created_at",
      [req.user.id, name, capacity],
    );
    return res.status(201).json({ event: { ...rows[0], available: capacity } });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/events", authenticate, async (_req, res, next) => {
  try {
    await pool.query(
      "UPDATE holds SET status = 'expired' WHERE status = 'active' AND expires_at <= now()",
    );
    const { rows } = await pool.query(`
      SELECT e.id, e.name, e.capacity, e.created_at,
        u.email AS organizer_email,
        e.capacity
          - COALESCE(h.seats, 0)
          - COALESCE(b.seats, 0) AS available
      FROM events e
      JOIN users u ON u.id = e.organizer_id
      LEFT JOIN (
        SELECT event_id, SUM(seats)::integer AS seats
        FROM holds WHERE status = 'active' AND expires_at > now()
        GROUP BY event_id
      ) h ON h.event_id = e.id
      LEFT JOIN (
        SELECT event_id, SUM(seats)::integer AS seats
        FROM bookings WHERE status = 'confirmed'
        GROUP BY event_id
      ) b ON b.event_id = e.id
      ORDER BY e.created_at DESC
    `);
    return res.json({ events: rows });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/events/:eventId/holds", authenticate, async (req, res, next) => {
  const seats = Number(req.body?.seats);
  if (!Number.isSafeInteger(seats) || seats < 1 || seats > 1000000) {
    return sendError(res, 400, "Seats must be a positive whole number.");
  }
  try {
    const hold = await inTransaction(async (client) => {
      const event = await client.query("SELECT id, capacity FROM events WHERE id = $1 FOR UPDATE", [req.params.eventId]);
      if (!event.rowCount) return { error: [404, "Event not found."] };
      await expireEventHolds(client, event.rows[0].id);
      const inventory = await client.query(
        `SELECT
          COALESCE((SELECT SUM(seats) FROM holds WHERE event_id = $1 AND status = 'active'), 0)::integer
          + COALESCE((SELECT SUM(seats) FROM bookings WHERE event_id = $1 AND status = 'confirmed'), 0)::integer
          AS claimed`,
        [event.rows[0].id],
      );
      if (event.rows[0].capacity - inventory.rows[0].claimed < seats) {
        return { error: [409, "Not enough seats are available."] };
      }
      const result = await client.query(
        `INSERT INTO holds(event_id, user_id, seats, expires_at)
         VALUES ($1, $2, $3, now() + ($4 * interval '1 second'))
         RETURNING id, event_id, seats, status, expires_at`,
        [event.rows[0].id, req.user.id, seats, holdTtlSeconds],
      );
      return { hold: result.rows[0] };
    });
    if (hold.error) return sendError(res, hold.error[0], hold.error[1]);
    return res.status(201).json({ hold: hold.hold });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/holds/:holdId/confirm", authenticate, async (req, res, next) => {
  const key = String(req.get("Idempotency-Key") || "").trim();
  if (!key || key.length > 200) return sendError(res, 400, "A valid Idempotency-Key header is required.");
  try {
    const outcome = await inTransaction(async (client) => {
      const prior = await client.query(
        `SELECT b.id, b.event_id, b.seats, b.status, b.created_at, e.name AS event_name
         FROM bookings b JOIN events e ON e.id = b.event_id
         WHERE b.user_id = $1 AND b.idempotency_key = $2`,
        [req.user.id, key],
      );
      if (prior.rowCount) return { booking: prior.rows[0] };

      const found = await client.query("SELECT event_id FROM holds WHERE id = $1 AND user_id = $2", [req.params.holdId, req.user.id]);
      if (!found.rowCount) return { error: [404, "Hold not found."] };
      const event = await client.query("SELECT id FROM events WHERE id = $1 FOR UPDATE", [found.rows[0].event_id]);
      const holdResult = await client.query("SELECT * FROM holds WHERE id = $1 AND user_id = $2 FOR UPDATE", [req.params.holdId, req.user.id]);
      const hold = holdResult.rows[0];
      if (hold.status === "confirmed") {
        const existing = await client.query(
          `SELECT b.id, b.event_id, b.seats, b.status, b.created_at, e.name AS event_name
           FROM bookings b JOIN events e ON e.id = b.event_id
           WHERE b.hold_id = $1 AND b.user_id = $2`,
          [hold.id, req.user.id],
        );
        if (existing.rowCount) return { booking: existing.rows[0] };
      }
      if (hold.status !== "active" || new Date(hold.expires_at) <= new Date()) {
        if (hold.status === "active") await client.query("UPDATE holds SET status = 'expired' WHERE id = $1", [hold.id]);
        return { error: [409, "This hold has expired or is no longer active."] };
      }
      await client.query("UPDATE holds SET status = 'confirmed' WHERE id = $1", [hold.id]);
      const created = await client.query(
        `INSERT INTO bookings(event_id, user_id, hold_id, seats, idempotency_key)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, event_id, seats, status, created_at`,
        [hold.event_id, req.user.id, hold.id, hold.seats, key],
      );
      const eventName = await client.query("SELECT name FROM events WHERE id = $1", [hold.event_id]);
      return { booking: { ...created.rows[0], event_name: eventName.rows[0].name } };
    });
    if (outcome.error) return sendError(res, outcome.error[0], outcome.error[1]);
    return res.status(200).json({ booking: outcome.booking });
  } catch (error) {
    if (error.code === "23505") {
      const { rows } = await pool.query(
        `SELECT b.id, b.event_id, b.seats, b.status, b.created_at, e.name AS event_name
         FROM bookings b JOIN events e ON e.id = b.event_id
         WHERE b.user_id = $1 AND b.idempotency_key = $2`,
        [req.user.id, String(req.get("Idempotency-Key") || "").trim()],
      );
      if (rows[0]) return res.json({ booking: rows[0] });
    }
    return next(error);
  }
});

app.delete("/api/holds/:holdId", authenticate, async (req, res, next) => {
  try {
    const result = await inTransaction(async (client) => {
      const found = await client.query("SELECT event_id FROM holds WHERE id = $1 AND user_id = $2", [req.params.holdId, req.user.id]);
      if (!found.rowCount) return { error: [404, "Hold not found."] };
      await client.query("SELECT id FROM events WHERE id = $1 FOR UPDATE", [found.rows[0].event_id]);
      const hold = await client.query("SELECT status FROM holds WHERE id = $1 AND user_id = $2 FOR UPDATE", [req.params.holdId, req.user.id]);
      if (hold.rows[0].status === "active") {
        await client.query("UPDATE holds SET status = 'cancelled' WHERE id = $1", [req.params.holdId]);
      }
      return {};
    });
    if (result.error) return sendError(res, result.error[0], result.error[1]);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/bookings/:bookingId", authenticate, async (req, res, next) => {
  try {
    const result = await inTransaction(async (client) => {
      const found = await client.query("SELECT event_id FROM bookings WHERE id = $1 AND user_id = $2", [req.params.bookingId, req.user.id]);
      if (!found.rowCount) return { error: [404, "Booking not found."] };
      await client.query("SELECT id FROM events WHERE id = $1 FOR UPDATE", [found.rows[0].event_id]);
      await client.query(
        "UPDATE bookings SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'confirmed'",
        [req.params.bookingId, req.user.id],
      );
      return {};
    });
    if (result.error) return sendError(res, result.error[0], result.error[1]);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.get("/api/me/reservations", authenticate, async (req, res, next) => {
  try {
    await pool.query(
      "UPDATE holds SET status = 'expired' WHERE user_id = $1 AND status = 'active' AND expires_at <= now()",
      [req.user.id],
    );
    const { rows } = await pool.query(
      `SELECT 'hold' AS kind, h.id, h.event_id, e.name AS event_name, h.seats, h.status,
          h.expires_at, h.created_at, NULL::text AS idempotency_key
       FROM holds h JOIN events e ON e.id = h.event_id
       WHERE h.user_id = $1
       UNION ALL
       SELECT 'booking', b.id, b.event_id, e.name, b.seats, b.status,
          NULL::timestamptz, b.created_at, b.idempotency_key
       FROM bookings b JOIN events e ON e.id = b.event_id
       WHERE b.user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id],
    );
    return res.json({ reservations: rows });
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
  return res.status(500).json({ error: "An unexpected server error occurred." });
});

function setSession(res, user) {
  const token = jwt.sign({ id: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
  res.cookie(cookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  });
}

async function expireEventHolds(client, eventId) {
  await client.query(
    "UPDATE holds SET status = 'expired' WHERE event_id = $1 AND status = 'active' AND expires_at <= now()",
    [eventId],
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = app.listen(port, () => console.log(`Seatbook listening on port ${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(async () => {
      await pool.end();
      process.exit(0);
    }));
  }
}

export { app };
