import { z } from 'zod';
import { pageQuerySchema, pageViewSchema } from '@commons/dtos/pagination.dto.js';
import type { AvailableSlot } from '@modules/availability/domain/availability.js';

// z.guid() rather than z.uuid(), for the reason given in book-appointment.dto.ts.
export const dealershipIdSchema = z.guid();

export const availabilityQuerySchema = z.object({
  serviceTypeCode: z.string().trim().min(1).max(64),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  /** Overrides the configured default. Bounded so one caller cannot ask for 1-minute steps across a fortnight. */
  granularityMinutes: z.coerce.number().int().min(5).max(480).optional(),
  ...pageQuerySchema.shape,
});

export type AvailabilityQueryDto = z.infer<typeof availabilityQuerySchema>;

export const availabilitySlotViewSchema = z.object({
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  technicians: z.number().int(),
  serviceBays: z.number().int(),
  /** How many such appointments could be booked at once — the binding resource. */
  capacity: z.number().int(),
});

export type AvailabilitySlotView = z.infer<typeof availabilitySlotViewSchema>;

export const availabilityViewSchema = z.object({
  dealershipId: z.guid(),
  timezone: z.string(),
  serviceType: z.object({
    code: z.string(),
    name: z.string(),
    durationMinutes: z.number().int(),
  }),
  window: z.object({ from: z.iso.datetime(), to: z.iso.datetime() }),
  granularityMinutes: z.number().int(),
  /**
   * The workshop's whole grid for the window, full slots included: `capacity: 0`
   * means taken, which is a different answer from a slot that is not here at all.
   * Advisory either way — a slot listed as free can still lose a race at
   * `POST /appointments`, which is the only authority on whether a booking is legal.
   */
  slots: z.array(availabilitySlotViewSchema),
  /** Counts the whole window, so a client can tell a short day from a short page. */
  page: pageViewSchema,
});

export type AvailabilityView = z.infer<typeof availabilityViewSchema>;

export function toSlotView(slot: AvailableSlot): AvailabilitySlotView {
  return {
    startsAt: slot.start.toISOString(),
    endsAt: slot.end.toISOString(),
    technicians: slot.technicianCount,
    serviceBays: slot.bayCount,
    capacity: slot.capacity,
  };
}
