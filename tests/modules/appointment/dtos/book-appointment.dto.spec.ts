import { describe, expect, it } from 'vitest';
import {
  appointmentIdSchema,
  bookAppointmentSchema,
} from '@modules/appointment/dtos/book-appointment.dto.js';

const valid = {
  dealershipId: '11111111-1111-1111-1111-111111111111',
  vehicleId: '31111111-0000-0000-0000-000000000001',
  serviceTypeCode: 'INTERIM_SERVICE',
  desiredStart: '2026-11-27T09:00:00Z',
};

describe('bookAppointmentSchema', () => {
  /**
   * Regression. `z.uuid()` enforces the RFC-4122 version and variant bits, which
   * Postgres' `uuid` type does not. Every seeded id is a memorable
   * 11111111-… string that the database accepts and that z.uuid() rejects, so
   * validating more strictly than the column turned every real request into a 400.
   */
  it('accepts an id the database accepts, not only an RFC-4122 v4 one', () => {
    expect(bookAppointmentSchema.safeParse(valid).success).toBe(true);
    expect(appointmentIdSchema.safeParse('21111111-0000-0000-0000-000000000001').success).toBe(
      true,
    );
  });

  it('still rejects something that is not an id at all', () => {
    expect(bookAppointmentSchema.safeParse({ ...valid, dealershipId: 'nope' }).success).toBe(false);
    expect(appointmentIdSchema.safeParse('1234').success).toBe(false);
  });

  it('E5 · reports every problem at once rather than the first', () => {
    const result = bookAppointmentSchema.safeParse({ dealershipId: 'nope', vehicleId: 'x' });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual(
        expect.arrayContaining(['dealershipId', 'vehicleId', 'serviceTypeCode', 'desiredStart']),
      );
    }
  });

  it('requires an ISO-8601 instant for the desired start', () => {
    expect(bookAppointmentSchema.safeParse({ ...valid, desiredStart: 'tomorrow' }).success).toBe(
      false,
    );
    expect(
      bookAppointmentSchema.safeParse({ ...valid, desiredStart: '2026-11-27T09:00:00+00:00' })
        .success,
    ).toBe(true);
  });

  it('strips anything the caller invented', () => {
    const result = bookAppointmentSchema.parse({
      ...valid,
      technicianId: 'pick-dave',
      admin: true,
    });

    expect(result).not.toHaveProperty('technicianId');
    expect(result).not.toHaveProperty('admin');
  });

  it('names the vehicle by id, not by a free-text identifier', () => {
    expect(
      bookAppointmentSchema.safeParse({ ...valid, vehicleId: 'WVWZZZ1KZAW000001' }).success,
    ).toBe(false);
  });
});
