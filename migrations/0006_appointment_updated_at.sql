-- `updated_at` is only honest if nothing can forget it. A reschedule, a
-- cancellation, a future bulk reassignment and a DBA's one-off UPDATE all have
-- to maintain it, so the database maintains it instead of each code path.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER appointment_set_updated_at
  BEFORE UPDATE ON appointment
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
