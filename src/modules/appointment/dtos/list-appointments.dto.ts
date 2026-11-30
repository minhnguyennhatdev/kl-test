import { z } from 'zod';
import { APPOINTMENT_STATUSES } from '@modules/appointment/domain/appointment-status.js';

/** The workshop day view: what is on, for whom, between two instants. */
export const listAppointmentsSchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  technicianId: z.guid().optional(),
  vin: z.string().trim().min(5).max(32).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type ListAppointmentsDto = z.infer<typeof listAppointmentsSchema>;
