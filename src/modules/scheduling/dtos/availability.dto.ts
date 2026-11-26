import { z } from 'zod';
import type { AvailableSlot } from '@modules/scheduling/domain/availability.js';

// z.guid() rather than z.uuid(), for the reason given in book-appointment.dto.ts.
export const dealershipIdSchema = z.guid();

export const availabilityQuerySchema = z.object({
  serviceTypeCode: z.string().trim().min(1).max(64),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  /** Overrides the configured default. Bounded so one caller cannot ask for 1-minute steps across a fortnight. */
  granularityMinutes: z.coerce.number().int().min(5).max(480).optional(),
});

export type AvailabilityQueryDto = z.infer<typeof availabilityQuerySchema>;

export interface AvailabilitySlotView {
  startsAt: string;
  endsAt: string;
  technicians: number;
  serviceBays: number;
  capacity: number;
}

export interface AvailabilityView {
  dealershipId: string;
  timezone: string;
  serviceType: { code: string; name: string; durationMinutes: number };
  window: { from: string; to: string };
  granularityMinutes: number;
  /**
   * Advisory. A slot listed here can still lose a race at `POST /appointments`,
   * which is the only authority on whether a booking is legal.
   */
  slots: AvailabilitySlotView[];
}

export function toSlotView(slot: AvailableSlot): AvailabilitySlotView {
  return {
    startsAt: slot.start.toISOString(),
    endsAt: slot.end.toISOString(),
    technicians: slot.technicianCount,
    serviceBays: slot.bayCount,
    capacity: slot.capacity,
  };
}
