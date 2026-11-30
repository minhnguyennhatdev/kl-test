import { z } from 'zod';
import { pageQuerySchema } from '@commons/dtos/pagination.dto.js';
import { APPOINTMENT_STATUSES } from '@modules/appointment/domain/appointment-status.js';

/** The workshop day view: what is on, for whom, between two instants. */
export const listAppointmentsSchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  technicianId: z.guid().optional(),
  vin: z.string().trim().min(5).max(32).optional(),
  ...pageQuerySchema.shape,
});

export type ListAppointmentsDto = z.infer<typeof listAppointmentsSchema>;
