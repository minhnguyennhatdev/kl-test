-- The brief books "a specific vehicle"; it never mentions a VIN (that belongs to
-- another scenario). A vehicle is named by its id everywhere — the booking
-- request, the appointment and the overlap constraint, which already keys on
-- vehicle_id — so the column carried nothing the domain uses.
--
-- What goes with it: the UNIQUE that kept one physical car to one row. Nothing
-- now stops a clerk registering the same car twice, and two rows for one car
-- would not be caught by appointment_vehicle_no_overlap. Accepted (ASM-17):
-- registering vehicles is outside this service.
ALTER TABLE vehicle DROP COLUMN vin;
