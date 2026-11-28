import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { ReferenceRepositoryImplement } from '@modules/reference/implements/reference-repository.implement.js';
import { ReferenceServiceImplement } from '@modules/reference/implements/reference-service.implement.js';
import { type TestDatabase, startTestDatabase } from '@tests/support/postgres.js';
import {
  type SchedulingFixtures,
  createSchedulingFixtures,
} from '@tests/support/scheduling-fixtures.js';

/**
 * One read, so a client stops hard-coding dealership ids, service codes and
 * VINs. What matters here is that it agrees with the database and that the
 * principal header is the only thing deciding what a caller sees.
 */
describe('the reference data a booking is assembled from', () => {
  let db: TestDatabase;
  let fx: SchedulingFixtures;
  let reference: ReferenceServiceImplement;

  const filter = { limit: 50 };

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createSchedulingFixtures(db.pool);
    reference = new ReferenceServiceImplement(new ReferenceRepositoryImplement(db.dataSource));
  });

  afterAll(async () => {
    await db.stop();
  });

  it('answers the dealership list with no scope, because that is how a client finds one', async () => {
    const view = await reference.load({ filter });

    expect(view.dealerships.map((d) => d.name)).toEqual([
      'Keyloop Motors — Oxford',
      'Keyloop Motors — Reading',
    ]);
    expect(view.dealership).toBeNull();
    expect(view.serviceTypes).toEqual([]);
    expect(view.vehicles).toEqual([]);
  });

  it('answers one dealership’s whole context in a single read', async () => {
    const view = await reference.load({ dealershipId: fx.dealershipId, filter });

    expect(view.dealership).toMatchObject({
      id: fx.dealershipId,
      name: 'Keyloop Motors — Reading',
      timezone: 'Europe/London',
    });

    expect(view.serviceTypes.map((s) => s.code).sort()).toEqual([
      'BODY_REPAIR',
      'EV_BATTERY_HEALTH',
      'INTERIM_SERVICE',
      'PAINT',
    ]);
    expect(view.serviceTypes.find((s) => s.code === 'EV_BATTERY_HEALTH')).toMatchObject({
      name: 'EV battery health check',
      durationMinutes: 120,
      requiredSkills: ['EV_HV'],
      requiredCapabilities: ['EV_CHARGER'],
    });

    expect(view.vehicles.map((v) => v.vin)).toEqual([...fx.vins].sort());
    expect(view.vehicles.every((v) => v.customerName === 'Margaret Hale')).toBe(true);

    // The list is always there, so a client can offer a dealership switch
    // without a second call.
    expect(view.dealerships).toHaveLength(2);
  });

  it('does not leak another dealership’s customer, though the vehicle table is tenant-free', async () => {
    const ours = await reference.load({ dealershipId: fx.dealershipId, filter });
    expect(ours.vehicles.map((v) => v.vin)).not.toContain(fx.foreignVin);

    const theirs = await reference.load({ dealershipId: fx.otherDealershipId, filter });
    expect(theirs.vehicles.map((v) => v.vin)).toEqual([fx.foreignVin]);
    expect(theirs.serviceTypes).toEqual([]);
  });

  it('searches vehicles only, and leaves the closed lists alone', async () => {
    const view = await reference.load({
      dealershipId: fx.dealershipId,
      filter: { search: fx.vins[0], limit: 50 },
    });

    expect(view.vehicles.map((v) => v.vin)).toEqual([fx.vins[0]]);
    // Narrowing the car must not narrow the menu of what can be done to it.
    expect(view.serviceTypes).toHaveLength(4);
  });

  it('matches a vehicle by make, model or owner, not just VIN', async () => {
    for (const term of ['volkswagen', 'golf', 'margaret']) {
      const view = await reference.load({
        dealershipId: fx.dealershipId,
        filter: { search: term, limit: 50 },
      });
      expect(view.vehicles).toHaveLength(fx.vins.length);
    }

    const nothing = await reference.load({
      dealershipId: fx.dealershipId,
      filter: { search: 'no such car', limit: 50 },
    });
    expect(nothing.vehicles).toEqual([]);
  });

  it('bounds the vehicle list, because callers search rather than enumerate', async () => {
    const view = await reference.load({
      dealershipId: fx.dealershipId,
      filter: { limit: 2 },
    });

    expect(view.vehicles).toHaveLength(2);
  });

  it('says a scope does not exist rather than that it services nothing', async () => {
    await expect(reference.load({ dealershipId: randomUUID(), filter })).rejects.toMatchObject({
      code: DOMAIN_ERROR.DEALERSHIP_NOT_FOUND,
    });
  });
});
