-- btree_gist lets a GiST index mix a scalar equality operand (uuid WITH =) with a
-- range overlap operand (tstzrange WITH &&) in one EXCLUDE constraint. Without it
-- the overlap constraints in 0004 cannot be created.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE appointment_status AS ENUM (
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW'
);
