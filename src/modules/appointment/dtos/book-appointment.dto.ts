import { z } from 'zod';

/**
 * Exactly what the scenario asks for: a vehicle, a service type, a dealership and
 * a desired time. No technician and no bay — the system assigns those (ASM-1),
 * and `preferredTechnicianId` is a hint that reorders candidates rather than a
 * guarantee.
 */
export const bookAppointmentSchema = z.object({
  // z.guid(), not z.uuid(): Postgres' `uuid` type accepts any 8-4-4-4-12 hex
  // string, and the seeded demo ids are deliberately memorable rather than
  // RFC-4122 version-4. Validating more strictly than the database would reject
  // ids that legitimately exist in it.
  dealershipId: z.guid(),
  vin: z.string().trim().min(5).max(32),
  serviceTypeCode: z.string().trim().min(1).max(64),
  desiredStart: z.iso.datetime({ offset: true }),
  preferredTechnicianId: z.guid().optional(),
  notes: z.string().max(500).optional(),
});

export type BookAppointmentDto = z.infer<typeof bookAppointmentSchema>;

export const appointmentIdSchema = z.guid();
