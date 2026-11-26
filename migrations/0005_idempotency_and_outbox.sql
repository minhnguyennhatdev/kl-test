-- A double-clicked "Book" button, or a client retry after a timeout, must not
-- create a second appointment. The key is claimed with INSERT ... ON CONFLICT
-- DO NOTHING: inserting a row means first arrival, no row means replay.
CREATE TABLE idempotency_key (
  key                  text PRIMARY KEY,
  request_fingerprint  text NOT NULL,
  state                text NOT NULL DEFAULT 'IN_FLIGHT'
                            CHECK (state IN ('IN_FLIGHT', 'COMPLETED')),
  response_status      int,
  response_body        jsonb,
  appointment_id       uuid REFERENCES appointment(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  completed_at         timestamptz
);
CREATE INDEX idempotency_key_created ON idempotency_key (created_at);

-- Written in the same transaction as the appointment, so an event can never be
-- published for a booking that rolled back. The relay is out of scope.
CREATE TABLE outbox (
  id            bigserial PRIMARY KEY,
  topic         text NOT NULL,
  payload       jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);
CREATE INDEX outbox_unpublished ON outbox (id) WHERE published_at IS NULL;
