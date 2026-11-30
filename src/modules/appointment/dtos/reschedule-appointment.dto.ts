import { z } from 'zod';

/**
 * A reschedule names a new time and nothing else. The technician and bay are
 * reassigned from scratch (ASM-1) — the original pair may be busy at the new
 * time, and holding onto it would turn a movable appointment into a rejected one.
 */
export const rescheduleAppointmentSchema = z.object({
  desiredStart: z.iso.datetime({ offset: true }),
  preferredTechnicianId: z.guid().optional(),
  notes: z.string().max(500).optional(),
});

export type RescheduleAppointmentDto = z.infer<typeof rescheduleAppointmentSchema>;
