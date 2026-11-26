import { z } from 'zod';

/** A cancellation may carry a reason; an empty body is a valid cancellation. */
export const cancelAppointmentSchema = z
  .object({ reason: z.string().trim().max(500).optional() })
  .nullish()
  .transform((value) => value ?? {});

export type CancelAppointmentDto = z.infer<typeof cancelAppointmentSchema>;
