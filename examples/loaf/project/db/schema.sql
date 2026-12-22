CREATE TABLE customers (
  id         TEXT PRIMARY KEY,
  email      TEXT UNIQUE,
  closed_at  TIMESTAMP
);

CREATE TABLE orders (
  id              TEXT PRIMARY KEY,
  customer_id     TEXT REFERENCES customers (id),
  loaves          INTEGER NOT NULL,
  price_in_cents  INTEGER NOT NULL,
  status          TEXT NOT NULL,
  ordered_at      TIMESTAMP NOT NULL
);
