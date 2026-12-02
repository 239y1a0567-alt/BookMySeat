CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user'
  CHECK (role IN ('user', 'admin'));

CREATE TABLE IF NOT EXISTS event_categories (
  id BIGSERIAL PRIMARY KEY,
  parent_id BIGINT REFERENCES event_categories(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  organizer_id BIGINT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  category_id BIGINT REFERENCES event_categories(id),
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  poster_data BYTEA,
  poster_mime TEXT,
  starts_at TIMESTAMPTZ,
  venue TEXT,
  city TEXT,
  price_per_seat NUMERIC(12, 2) CHECK (price_per_seat >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  seating_mode TEXT NOT NULL DEFAULT 'reserved'
    CHECK (seating_mode IN ('reserved', 'general')),
  status TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('draft', 'published', 'cancelled')),
  is_demo BOOLEAN NOT NULL DEFAULT false,
  demo_key TEXT,
  featured BOOLEAN NOT NULL DEFAULT false,
  offer_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS category_id BIGINT REFERENCES event_categories(id),
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS poster_data BYTEA,
  ADD COLUMN IF NOT EXISTS poster_mime TEXT,
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS venue TEXT,
  ADD COLUMN IF NOT EXISTS city TEXT,
  ADD COLUMN IF NOT EXISTS price_per_seat NUMERIC(12, 2) CHECK (price_per_seat >= 0),
  ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS seating_mode TEXT NOT NULL DEFAULT 'reserved'
    CHECK (seating_mode IN ('reserved', 'general')),
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('draft', 'published', 'cancelled')),
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS demo_key TEXT,
  ADD COLUMN IF NOT EXISTS featured BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS offer_label TEXT;

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS seats_per_row INTEGER NOT NULL DEFAULT 6
  CHECK (seats_per_row BETWEEN 2 AND 12);

CREATE UNIQUE INDEX IF NOT EXISTS events_demo_key_unique
  ON events(demo_key) WHERE demo_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_public_schedule
  ON events(status, starts_at) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS events_category_city
  ON events(category_id, lower(city)) WHERE status = 'published';

CREATE TABLE IF NOT EXISTS holds (
  id BIGSERIAL PRIMARY KEY,
  event_id BIGINT NOT NULL REFERENCES events(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  seats INTEGER NOT NULL CHECK (seats > 0),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'cancelled', 'expired', 'confirmed')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS holds_active_event_expiry
  ON holds(event_id, expires_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS holds_user_created
  ON holds(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bookings (
  id BIGSERIAL PRIMARY KEY,
  event_id BIGINT NOT NULL REFERENCES events(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  hold_id BIGINT NOT NULL UNIQUE REFERENCES holds(id),
  seats INTEGER NOT NULL CHECK (seats > 0),
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('confirmed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS bookings_event_status
  ON bookings(event_id, status);
CREATE INDEX IF NOT EXISTS bookings_user_created
  ON bookings(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS seat_claims (
  id BIGSERIAL PRIMARY KEY,
  event_id BIGINT NOT NULL REFERENCES events(id),
  seat_index INTEGER NOT NULL CHECK (seat_index >= 0),
  seat_label TEXT NOT NULL,
  hold_id BIGINT NOT NULL REFERENCES holds(id),
  booking_id BIGINT REFERENCES bookings(id),
  status TEXT NOT NULL CHECK (status IN ('held', 'booked', 'released')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hold_id, seat_index)
);

CREATE UNIQUE INDEX IF NOT EXISTS seat_claims_one_active_seat
  ON seat_claims(event_id, seat_index) WHERE status IN ('held', 'booked');
CREATE INDEX IF NOT EXISTS seat_claims_hold
  ON seat_claims(hold_id, seat_index);
CREATE INDEX IF NOT EXISTS seat_claims_booking
  ON seat_claims(booking_id, seat_index) WHERE booking_id IS NOT NULL;
