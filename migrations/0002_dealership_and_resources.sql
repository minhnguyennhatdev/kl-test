CREATE TABLE dealership (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                      text NOT NULL,
  -- IANA zone. Opening hours are wall-clock local; instants are stored UTC.
  timezone                  text NOT NULL,
  turnaround_buffer_minutes int  NOT NULL DEFAULT 0
                                 CHECK (turnaround_buffer_minutes >= 0),
  created_at                timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE opening_hours (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL REFERENCES dealership(id) ON DELETE CASCADE,
  weekday       smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7), -- ISO-8601: 1 = Monday
  opens         time NOT NULL,
  closes        time NOT NULL,
  CONSTRAINT opening_hours_ordered CHECK (closes > opens)
);
CREATE INDEX opening_hours_lookup ON opening_hours (dealership_id, weekday);

-- Dated overrides: bank holidays (is_closed) or one-off hours.
CREATE TABLE opening_exception (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL REFERENCES dealership(id) ON DELETE CASCADE,
  on_date       date NOT NULL,
  is_closed     boolean NOT NULL DEFAULT true,
  opens         time,
  closes        time,
  reason        text,
  UNIQUE (dealership_id, on_date),
  CONSTRAINT opening_exception_hours CHECK (
    is_closed OR (opens IS NOT NULL AND closes IS NOT NULL AND closes > opens)
  )
);

CREATE TABLE service_type (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id          uuid NOT NULL REFERENCES dealership(id) ON DELETE CASCADE,
  code                   text NOT NULL,
  name                   text NOT NULL,
  duration_minutes       int  NOT NULL CHECK (duration_minutes > 0),
  required_skills        text[] NOT NULL DEFAULT '{}',
  required_capabilities  text[] NOT NULL DEFAULT '{}',
  UNIQUE (dealership_id, code)
);

CREATE TABLE service_bay (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL REFERENCES dealership(id) ON DELETE CASCADE,
  name          text NOT NULL,
  capabilities  text[] NOT NULL DEFAULT '{}',
  UNIQUE (dealership_id, name)
);
CREATE INDEX service_bay_capabilities ON service_bay USING gin (capabilities);

CREATE TABLE technician (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL REFERENCES dealership(id) ON DELETE CASCADE,
  full_name     text NOT NULL,
  skills        text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX technician_skills ON technician USING gin (skills);

-- ASM: shifts are materialised as concrete ranges over the booking horizon rather
-- than stored as recurrence rules. Recurrence + exceptions + DST evaluated at query
-- time is a correctness minefield; concrete ranges make availability a range query.
CREATE TABLE technician_shift (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES technician(id) ON DELETE CASCADE,
  slot          tstzrange NOT NULL,
  CONSTRAINT technician_shift_non_empty CHECK (NOT isempty(slot)),
  CONSTRAINT technician_shift_half_open CHECK (lower_inc(slot) AND NOT upper_inc(slot)),
  CONSTRAINT technician_shift_no_overlap
    EXCLUDE USING gist (technician_id WITH =, slot WITH &&)
);

-- Maintenance, sickness, holiday. Modelled as the same interval type as an
-- appointment so availability has one code path, not two. Exactly one resource
-- column is set, which keeps real foreign keys instead of a polymorphic id.
CREATE TABLE resource_blackout (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id  uuid REFERENCES technician(id) ON DELETE CASCADE,
  service_bay_id uuid REFERENCES service_bay(id) ON DELETE CASCADE,
  slot           tstzrange NOT NULL,
  reason         text,
  CONSTRAINT blackout_one_resource CHECK (num_nonnulls(technician_id, service_bay_id) = 1),
  CONSTRAINT blackout_non_empty CHECK (NOT isempty(slot)),
  CONSTRAINT blackout_half_open CHECK (lower_inc(slot) AND NOT upper_inc(slot))
);
CREATE INDEX blackout_technician ON resource_blackout USING gist (technician_id, slot)
  WHERE technician_id IS NOT NULL;
CREATE INDEX blackout_bay ON resource_blackout USING gist (service_bay_id, slot)
  WHERE service_bay_id IS NOT NULL;
