-- A product decision, not a fix for a 23P01: the brief constrains bookings by
-- service bay and technician, and a vehicle is no longer one of the resources
-- a booking holds. The same car may now have overlapping appointments — two
-- jobs on one visit, or the same car entered by two customers who share it.
--
-- The technician and bay constraints from 0004 are untouched; they are the
-- invariant the brief asks for.
ALTER TABLE appointment DROP CONSTRAINT appointment_vehicle_no_overlap;
