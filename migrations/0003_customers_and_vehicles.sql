CREATE TABLE customer (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL REFERENCES dealership(id) ON DELETE CASCADE,
  full_name     text NOT NULL,
  email         text,
  phone         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_dealership ON customer (dealership_id);

-- VIN is globally unique: one physical vehicle exists once, whichever dealership
-- services it. This is what makes the cross-dealership double-booking guard in
-- 0004 meaningful.
CREATE TABLE vehicle (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vin         text NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  make        text NOT NULL,
  model       text NOT NULL,
  model_year  int,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vehicle_customer ON vehicle (customer_id);
