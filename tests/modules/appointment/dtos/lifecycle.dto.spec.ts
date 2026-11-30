import { describe, expect, it } from 'vitest';
import { cancelAppointmentSchema } from '@modules/appointment/dtos/cancel-appointment.dto.js';
import { listAppointmentsSchema } from '@modules/appointment/dtos/list-appointments.dto.js';
import { rescheduleAppointmentSchema } from '@modules/appointment/dtos/reschedule-appointment.dto.js';

describe('rescheduleAppointmentSchema', () => {
  it('takes a new time and nothing about resources', () => {
    const parsed = rescheduleAppointmentSchema.parse({
      desiredStart: '2026-03-03T09:00:00Z',
    });

    expect(parsed.desiredStart).toBe('2026-03-03T09:00:00Z');
  });

  it('accepts a seeded technician id, which is not an RFC-4122 v4 uuid', () => {
    const parsed = rescheduleAppointmentSchema.parse({
      desiredStart: '2026-03-03T09:00:00Z',
      preferredTechnicianId: '11111111-1111-1111-1111-111111111111',
    });

    expect(parsed.preferredTechnicianId).toBe('11111111-1111-1111-1111-111111111111');
  });

  it('rejects a move with no destination', () => {
    expect(() => rescheduleAppointmentSchema.parse({})).toThrow();
  });
});

describe('cancelAppointmentSchema', () => {
  it('treats an absent body as a cancellation with no reason', () => {
    expect(cancelAppointmentSchema.parse(undefined)).toEqual({});
    expect(cancelAppointmentSchema.parse(null)).toEqual({});
    expect(cancelAppointmentSchema.parse({})).toEqual({});
  });

  it('keeps a trimmed reason', () => {
    expect(cancelAppointmentSchema.parse({ reason: '  customer rebooked  ' })).toEqual({
      reason: 'customer rebooked',
    });
  });
});

describe('listAppointmentsSchema', () => {
  it('defaults to a page rather than the whole diary', () => {
    expect(listAppointmentsSchema.parse({}).limit).toBe(50);
  });

  it('caps the page size a caller can ask for', () => {
    expect(() => listAppointmentsSchema.parse({ limit: '5000' })).toThrow();
  });

  it('only accepts a status the domain knows', () => {
    expect(listAppointmentsSchema.parse({ status: 'CONFIRMED' }).status).toBe('CONFIRMED');
    expect(() => listAppointmentsSchema.parse({ status: 'PENCILLED_IN' })).toThrow();
  });
});
