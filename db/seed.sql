INSERT INTO event_categories(parent_id, slug, name, sort_order) VALUES
  (NULL, 'movies', 'Movies', 1),
  (NULL, 'cricket', 'Cricket', 2),
  (NULL, 'sports', 'Sports', 3),
  (NULL, 'entertainment', 'Entertainment', 4),
  (NULL, 'other-events', 'Other Events', 5)
ON CONFLICT (slug) DO UPDATE
SET parent_id = EXCLUDED.parent_id, name = EXCLUDED.name, sort_order = EXCLUDED.sort_order;

INSERT INTO event_categories(parent_id, slug, name, sort_order)
SELECT parent.id, child.slug, child.name, child.sort_order
FROM (VALUES
  ('movies', 'telugu-movies', 'Latest Telugu Movies', 1),
  ('movies', 'hindi-movies', 'Hindi Movies', 2),
  ('movies', 'tamil-movies', 'Tamil Movies', 3),
  ('movies', 'english-movies', 'English Movies', 4),
  ('movies', 'malayalam-movies', 'Malayalam Movies', 5),
  ('movies', 'upcoming-movies', 'Upcoming Movies', 6),
  ('movies', 'popular-movies', 'Popular Movies', 7),
  ('cricket', 'international-cricket', 'International Cricket Matches', 1),
  ('cricket', 'ipl-cricket', 'IPL Matches', 2),
  ('cricket', 't20-cricket', 'T20 Matches', 3),
  ('cricket', 'odi-cricket', 'ODI Matches', 4),
  ('cricket', 'test-cricket', 'Test Matches', 5),
  ('cricket', 'domestic-cricket', 'Domestic Cricket Matches', 6),
  ('sports', 'football', 'Football', 1),
  ('sports', 'kabaddi', 'Kabaddi', 2),
  ('sports', 'badminton', 'Badminton', 3),
  ('sports', 'volleyball', 'Volleyball', 4),
  ('sports', 'basketball', 'Basketball', 5),
  ('sports', 'tennis', 'Tennis', 6),
  ('sports', 'other-sports', 'Other Sports Events', 7),
  ('entertainment', 'live-music', 'Live Music Concerts', 1),
  ('entertainment', 'musical-nights', 'Musical Nights', 2),
  ('entertainment', 'dj-events', 'DJ Events', 3),
  ('entertainment', 'comedy-shows', 'Comedy Shows', 4),
  ('entertainment', 'dance-shows', 'Dance Shows', 5),
  ('entertainment', 'celebrity-events', 'Celebrity Events', 6),
  ('other-events', 'college-festivals', 'College Festivals', 1),
  ('other-events', 'cultural-programs', 'Cultural Programs', 2),
  ('other-events', 'technology-conferences', 'Technology Conferences', 3),
  ('other-events', 'workshops', 'Workshops', 4),
  ('other-events', 'educational-events', 'Educational Events', 5),
  ('other-events', 'business-conferences', 'Business Conferences', 6),
  ('other-events', 'food-festivals', 'Food Festivals', 7),
  ('other-events', 'religious-community-events', 'Religious and Community Events', 8)
) AS child(parent_slug, slug, name, sort_order)
JOIN event_categories parent ON parent.slug = child.parent_slug
ON CONFLICT (slug) DO UPDATE
SET parent_id = EXCLUDED.parent_id, name = EXCLUDED.name, sort_order = EXCLUDED.sort_order;

INSERT INTO events(
  organizer_id, name, category_id, description, image_url, venue, city,
  starts_at, price_per_seat, capacity, seats_per_row, seating_mode,
  status, is_demo, demo_key, featured, offer_label
)
SELECT
  $1,
  demo.name,
  category.id,
  'Sample demo listing for the SeatBook preview. This is not a real scheduled event.',
  '/images/events/' || demo.demo_key || '.jpg',
  demo.venue,
  demo.city,
  date_trunc('day', clock_timestamp()) + (demo.days_from_now + 1) * interval '1 day' + interval '18 hours',
  demo.price,
  demo.capacity,
  6,
  demo.seating_mode,
  'published',
  true,
  demo.demo_key,
  demo.featured,
  demo.offer_label
FROM (VALUES
  ('demo-movie-te', 'Telugu Cinema Preview · Demo', 'telugu-movies', 'photo-1489599849927-2ee91cede3ba', 'Sample Screen 1', 'Hyderabad', 1, 180, 180, 'reserved', true, 'Demo listing'),
  ('demo-movie-hi', 'Hindi Movie Night · Demo', 'hindi-movies', 'photo-1517604931442-7e0c8ed2963c', 'Sample Screen 2', 'Mumbai', 2, 220, 160, 'reserved', false, NULL),
  ('demo-movie-ta', 'Tamil Cinema Showcase · Demo', 'tamil-movies', 'photo-1440404653325-ab127d49abc1', 'Sample Screen 3', 'Chennai', 3, 190, 140, 'reserved', false, NULL),
  ('demo-movie-en', 'English Movie Premiere · Demo', 'english-movies', 'photo-1524985069026-dd778a71c7b4', 'Sample Screen 4', 'Bengaluru', 4, 260, 200, 'reserved', true, NULL),
  ('demo-movie-ml', 'Malayalam Film Evening · Demo', 'malayalam-movies', 'photo-1485846234645-a62644f84728', 'Sample Screen 5', 'Kochi', 5, 170, 130, 'reserved', false, NULL),
  ('demo-movie-upcoming', 'Upcoming Movie Preview · Demo', 'upcoming-movies', 'photo-1478720568477-152d9b164e26', 'Sample Preview Hall', 'Hyderabad', 7, 150, 100, 'reserved', false, 'Demo preview offer'),
  ('demo-movie-popular', 'Popular Movie Marathon · Demo', 'popular-movies', 'photo-1505685296765-3a2736de412f', 'Sample Cinema Hall', 'Delhi', 9, 240, 220, 'reserved', true, NULL),
  ('demo-cricket-international', 'International Cricket Match · Demo', 'international-cricket', 'photo-1531415074968-036ba1b575da', 'Sample Cricket Ground', 'Hyderabad', 2, 650, 420, 'reserved', true, 'Demo family offer'),
  ('demo-cricket-ipl', 'IPL Match Night · Demo', 'ipl-cricket', 'photo-1540747913346-19e32dc3e97e', 'Sample Stadium', 'Mumbai', 4, 850, 600, 'general', true, NULL),
  ('demo-cricket-t20', 'T20 Cricket Evening · Demo', 't20-cricket', 'photo-1624880357913-a8539238245b', 'Sample T20 Arena', 'Bengaluru', 6, 480, 360, 'general', false, NULL),
  ('demo-cricket-odi', 'ODI Match Day · Demo', 'odi-cricket', 'photo-1540747913346-19e32dc3e97e', 'Sample Sports Park', 'Chennai', 8, 520, 380, 'reserved', false, NULL),
  ('demo-cricket-test', 'Test Cricket Showcase · Demo', 'test-cricket', 'photo-1521412644187-c49fa049e84d', 'Sample Test Ground', 'Delhi', 10, 390, 320, 'reserved', false, NULL),
  ('demo-cricket-domestic', 'Domestic Cricket Final · Demo', 'domestic-cricket', 'photo-1517466787929-bc90951d0974', 'Sample County Ground', 'Hyderabad', 12, 300, 240, 'general', false, 'Demo early-bird'),
  ('demo-sport-football', 'Football Derby · Demo', 'football', 'photo-1522778119026-d647f0596c20', 'Sample Football Stadium', 'Mumbai', 3, 550, 500, 'reserved', true, NULL),
  ('demo-sport-kabaddi', 'Kabaddi Championship · Demo', 'kabaddi', 'photo-1521412644187-c49fa049e84d', 'Sample Indoor Arena', 'Hyderabad', 5, 320, 260, 'reserved', false, NULL),
  ('demo-sport-badminton', 'Badminton Open · Demo', 'badminton', 'photo-1626224583764-f87db24ac4ea', 'Sample Racquet Centre', 'Bengaluru', 7, 280, 180, 'reserved', false, NULL),
  ('demo-sport-volleyball', 'Volleyball League · Demo', 'volleyball', 'photo-1612872087720-bb876e2e67d1', 'Sample Volleyball Court', 'Chennai', 9, 240, 200, 'reserved', false, NULL),
  ('demo-sport-basketball', 'Basketball Finals · Demo', 'basketball', 'photo-1579952363873-27f3bade9f55', 'Sample Basketball Arena', 'Delhi', 11, 360, 280, 'reserved', true, NULL),
  ('demo-sport-tennis', 'Tennis Open · Demo', 'tennis', 'photo-1622279457486-62dcc4a431d6', 'Sample Tennis Club', 'Hyderabad', 13, 420, 220, 'reserved', false, NULL),
  ('demo-sport-other', 'City Run and Sports Day · Demo', 'other-sports', 'photo-1461896836934-ffe607ba8211', 'Sample City Sports Park', 'Mumbai', 15, 120, 500, 'general', false, NULL),
  ('demo-ent-live-music', 'Live Music Festival · Demo', 'live-music', 'photo-1506157786151-b8491531f063', 'Sample Open-Air Stage', 'Hyderabad', 2, 700, 700, 'general', true, 'Demo group offer'),
  ('demo-ent-musical-night', 'Acoustic Musical Night · Demo', 'musical-nights', 'photo-1516280440614-37939bbacd81', 'Sample Music Hall', 'Bengaluru', 4, 450, 250, 'reserved', false, NULL),
  ('demo-ent-dj', 'DJ After Dark · Demo', 'dj-events', 'photo-1470229722913-7c0e2dbbafd3', 'Sample Club Arena', 'Mumbai', 6, 520, 380, 'general', true, NULL),
  ('demo-ent-comedy', 'Stand-up Comedy Hour · Demo', 'comedy-shows', 'photo-1503095396549-807759245b35', 'Sample Comedy Theatre', 'Chennai', 8, 300, 180, 'reserved', false, NULL),
  ('demo-ent-dance', 'Contemporary Dance Showcase · Demo', 'dance-shows', 'photo-1504609813442-a8924e83f76e', 'Sample Performing Arts Hall', 'Delhi', 10, 340, 220, 'reserved', false, NULL),
  ('demo-ent-celebrity', 'Celebrity Conversation · Demo', 'celebrity-events', 'photo-1501386761578-eac5c94b800a', 'Sample Convention Stage', 'Hyderabad', 12, 600, 300, 'reserved', false, 'Demo offer'),
  ('demo-other-college', 'College Spring Festival · Demo', 'college-festivals', 'photo-1492684223066-81342ee5ff30', 'Sample Campus Grounds', 'Bengaluru', 3, 90, 800, 'general', true, NULL),
  ('demo-other-culture', 'Cultural Program Evening · Demo', 'cultural-programs', 'photo-1524368535928-5b5e00ddc76b', 'Sample Cultural Centre', 'Chennai', 5, 160, 360, 'reserved', false, NULL),
  ('demo-other-tech', 'Technology Conference · Demo', 'technology-conferences', 'photo-1540575467063-178a50c2df87', 'Sample Convention Centre', 'Hyderabad', 7, 500, 450, 'reserved', true, NULL),
  ('demo-other-workshop', 'Creative Skills Workshop · Demo', 'workshops', 'photo-1519389950473-47ba0277781c', 'Sample Learning Studio', 'Mumbai', 9, 110, 90, 'reserved', false, NULL),
  ('demo-other-education', 'Education and Learning Forum · Demo', 'educational-events', 'photo-1521737711867-e3b97375f902', 'Sample Learning Centre', 'Delhi', 11, 80, 160, 'reserved', false, NULL),
  ('demo-other-business', 'Business Leaders Summit · Demo', 'business-conferences', 'photo-1517245386807-bb43f82c33c4', 'Sample Business Centre', 'Bengaluru', 13, 620, 320, 'reserved', false, NULL),
  ('demo-other-food', 'Food and Flavours Festival · Demo', 'food-festivals', 'photo-1555939594-58d7cb561ad1', 'Sample Food Park', 'Hyderabad', 15, 140, 600, 'general', true, 'Demo tasting offer'),
  ('demo-other-community', 'Community Gathering · Demo', 'religious-community-events', 'photo-1511795409834-ef04bbd61622', 'Sample Community Hall', 'Chennai', 17, 0, 400, 'general', false, NULL)
) AS demo(
  demo_key, name, category_slug, image_id, venue, city, days_from_now,
  price, capacity, seating_mode, featured, offer_label
)
JOIN event_categories category ON category.slug = demo.category_slug
ON CONFLICT (demo_key) WHERE demo_key IS NOT NULL DO NOTHING;

UPDATE events
SET image_url = '/images/events/' || demo_key || '.jpg'
WHERE demo_key IS NOT NULL
  AND is_demo
  AND image_url LIKE 'https://images.unsplash.com/%';
