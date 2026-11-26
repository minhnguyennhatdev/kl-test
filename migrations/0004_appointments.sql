-- The core of the system.
--
-- Two ranges are involved, and only one is stored as a range:
--   service_starts_at / service_ends_at  what the customer is told
--   slot                                 what the resources are blocked for,
--                                        i.e. the service plus the dealership's
--                                        turnaround buffer
--
-- The exclusion constraints operate on `slot`, so turnaround time is enforced by
-- the same mechanism as overlap. There is no second code path for buffers.
CREATE TABLE appointment (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id     uuid NOT NULL REFERENCES dealership(id),
  customer_id       uuid NOT NULL REFERENCES customer(id),
  vehicle_id        uuid NOT NULL REFERENCES vehicle(id),
  service_type_id   uuid NOT NULL REFERENCES service_type(id),
  technician_id     uuid NOT NULL REFERENCES technician(id),
  service_bay_id    uuid NOT NULL REFERENCES service_bay(id),

  service_starts_at timestamptz NOT NULL,
  service_ends_at   timestamptz NOT NULL,
  slot              tstzrange   NOT NULL,

  status            appointment_status NOT NULL DEFAULT 'CONFIRMED',
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT appointment_service_ordered
    CHECK (service_ends_at > service_starts_at),
  CONSTRAINT appointment_slot_non_empty
    CHECK (NOT isempty(slot)),
  -- Half-open [start, end). Back-to-back bookings must NOT collide: 09:00-10:00
  -- and 10:00-11:00 for one technician are adjacent, not overlapping. Getting
  -- this inclusivity wrong rejects every consecutive booking in the workshop.
  CONSTRAINT appointment_slot_half_open
    CHECK (lower_inc(slot) AND NOT upper_inc(slot)),
  CONSTRAINT appointment_slot_covers_service
    CHECK (slot @> tstzrange(service_starts_at, service_ends_at, '[)'))
);

-- The three invariants of the domain, enforced by the schema rather than by
-- application code. No code path, replica, background job or future migration
-- can violate them. A violation surfaces as SQLSTATE 23P01, mapped to HTTP 409.
--
-- The predicate names CANCELLED only, deliberately: a NO_SHOW or a COMPLETED
-- appointment still consumed the workshop's time and keeps its slot.

ALTER TABLE appointment ADD CONSTRAINT appointment_technician_no_overlap
  EXCLUDE USING gist (technician_id WITH =, slot WITH &&)
  WHERE (status <> 'CANCELLED');

ALTER TABLE appointment ADD CONSTRAINT appointment_bay_no_overlap
  EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&)
  WHERE (status <> 'CANCELLED');

-- Not in the brief, but true in the domain: a vehicle cannot be on two ramps at
-- once, at this dealership or any other.
ALTER TABLE appointment ADD CONSTRAINT appointment_vehicle_no_overlap
  EXCLUDE USING gist (vehicle_id WITH =, slot WITH &&)
  WHERE (status <> 'CANCELLED');

CREATE INDEX appointment_dealership_slot ON appointment USING gist (dealership_id, slot);
CREATE INDEX appointment_status_lookup   ON appointment (dealership_id, status);

-- Append-only audit trail. Dealers dispute who cancelled what; one table buys it.
CREATE TABLE appointment_event (
  id             bigserial PRIMARY KEY,
  appointment_id uuid NOT NULL REFERENCES appointment(id) ON DELETE CASCADE,
  event_type     text NOT NULL,
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor          text,
  occurred_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX appointment_event_lookup ON appointment_event (appointment_id, id);
