import { describe, expect, it } from 'vitest';
import { availabilityQuerySchema } from '@modules/availability/dtos/availability.dto.js';

const base = {
  serviceTypeCode: 'INTERIM_SERVICE',
  from: '2026-03-03T08:00:00Z',
  to: '2026-03-04T08:00:00Z',
};

describe('availabilityQuerySchema', () => {
  it('accepts a window and leaves granularity to configuration', () => {
    const parsed = availabilityQuerySchema.parse(base);

    expect(parsed.granularityMinutes).toBeUndefined();
    expect(parsed.serviceTypeCode).toBe('INTERIM_SERVICE');
  });

  it('coerces granularity from the query string', () => {
    const parsed = availabilityQuerySchema.parse({
      ...base,
      granularityMinutes: '15',
    });

    expect(parsed.granularityMinutes).toBe(15);
  });

  it('refuses a granularity fine enough to be a denial of service', () => {
    expect(() => availabilityQuerySchema.parse({ ...base, granularityMinutes: '1' })).toThrow();
  });

  it('requires an offset on the window bounds, so a local time cannot be guessed at', () => {
    expect(() => availabilityQuerySchema.parse({ ...base, from: '2026-03-03T08:00:00' })).toThrow();
  });

  it('requires a service type: availability is per job, not per diary', () => {
    const { serviceTypeCode, ...withoutService } = base;

    expect(() => availabilityQuerySchema.parse(withoutService)).toThrow();
    expect(serviceTypeCode).toBe('INTERIM_SERVICE');
  });
});
