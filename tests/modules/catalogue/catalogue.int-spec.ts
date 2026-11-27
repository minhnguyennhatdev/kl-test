import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { CatalogueRepositoryImplement } from '@modules/catalogue/implements/catalogue-repository.implement.js';
import { CatalogueServiceImplement } from '@modules/catalogue/implements/catalogue-service.implement.js';
import { type TestDatabase, startTestDatabase } from '@tests/support/postgres.js';
import {
  type SchedulingFixtures,
  createSchedulingFixtures,
} from '@tests/support/scheduling-fixtures.js';

/**
 * The reference reads. Their whole point is that a client stops hard-coding
 * dealership ids, service codes and VINs — so what matters here is that they
 * agree with the database and respect the same tenancy boundary as everything
 * else.
 */
describe('the catalogue a booking is assembled from', () => {
  let db: TestDatabase;
  let fx: SchedulingFixtures;
  let catalogue: CatalogueServiceImplement;

  const DEFAULT_LIMIT = { limit: 50 };

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createSchedulingFixtures(db.pool);
    catalogue = new CatalogueServiceImplement(new CatalogueRepositoryImplement(db.db));
  });

  afterAll(async () => {
    await db.stop();
  });

  it('lists dealerships without a scope, because that is how a client finds one', async () => {
    const dealerships = await catalogue.listDealerships();

    expect(dealerships.map((d) => d.name)).toEqual([
      'Keyloop Motors — Oxford',
      'Keyloop Motors — Reading',
    ]);
    expect(dealerships.every((d) => d.timezone === 'Europe/London')).toBe(true);
  });

  it('returns what this dealership services, with the skills each job needs', async () => {
    const serviceTypes = await catalogue.listServiceTypes({ dealershipId: fx.dealershipId });

    expect(serviceTypes.map((s) => s.code).sort()).toEqual([
      'BODY_REPAIR',
      'EV_BATTERY_HEALTH',
      'INTERIM_SERVICE',
      'PAINT',
    ]);

    const ev = serviceTypes.find((s) => s.code === 'EV_BATTERY_HEALTH');
    expect(ev).toMatchObject({
      name: 'EV battery health check',
      durationMinutes: 120,
      requiredSkills: ['EV_HV'],
      requiredCapabilities: ['EV_CHARGER'],
    });
  });

  it('returns the dealership’s vehicles, named by their owner', async () => {
    const vehicles = await catalogue.listVehicles({
      dealershipId: fx.dealershipId,
      filter: DEFAULT_LIMIT,
    });

    expect(vehicles).toHaveLength(fx.vins.length);
    expect(vehicles.every((v) => v.customerName === 'Margaret Hale')).toBe(true);
    expect(vehicles.map((v) => v.vin)).toEqual([...fx.vins].sort());
  });

  it('does not leak another dealership’s customer, though the vehicle table is tenant-free', async () => {
    const vehicles = await catalogue.listVehicles({
      dealershipId: fx.dealershipId,
      filter: DEFAULT_LIMIT,
    });

    // The VIN is globally unique and the row carries no dealership_id; the
    // boundary is the customer it hangs off (ASM-17 cuts the other way here).
    expect(vehicles.map((v) => v.vin)).not.toContain(fx.foreignVin);

    const theirs = await catalogue.listVehicles({
      dealershipId: fx.otherDealershipId,
      filter: DEFAULT_LIMIT,
    });
    expect(theirs.map((v) => v.vin)).toEqual([fx.foreignVin]);
  });

  it('searches rather than enumerates, and honours the bound', async () => {
    const byMake = await catalogue.listVehicles({
      dealershipId: fx.dealershipId,
      filter: { search: 'volkswagen', ...DEFAULT_LIMIT },
    });
    expect(byMake).toHaveLength(fx.vins.length);

    const byVin = await catalogue.listVehicles({
      dealershipId: fx.dealershipId,
      filter: { search: fx.vins[0], ...DEFAULT_LIMIT },
    });
    expect(byVin.map((v) => v.vin)).toEqual([fx.vins[0]]);

    const nothing = await catalogue.listVehicles({
      dealershipId: fx.dealershipId,
      filter: { search: 'no such car', ...DEFAULT_LIMIT },
    });
    expect(nothing).toEqual([]);

    const capped = await catalogue.listVehicles({
      dealershipId: fx.dealershipId,
      filter: { limit: 2 },
    });
    expect(capped).toHaveLength(2);
  });

  it('refuses another dealership’s catalogue', async () => {
    await expect(
      catalogue.listServiceTypes({
        principalDealershipId: fx.otherDealershipId,
        dealershipId: fx.dealershipId,
      }),
    ).rejects.toMatchObject({ code: DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION });

    await expect(
      catalogue.listVehicles({
        principalDealershipId: fx.otherDealershipId,
        dealershipId: fx.dealershipId,
        filter: DEFAULT_LIMIT,
      }),
    ).rejects.toMatchObject({ code: DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION });
  });

  it('says a dealership does not exist rather than that it services nothing', async () => {
    const ghost = randomUUID();

    await expect(
      catalogue.listServiceTypes({ dealershipId: ghost }),
    ).rejects.toMatchObject({ code: DOMAIN_ERROR.DEALERSHIP_NOT_FOUND });
  });

  it('answers empty for a real dealership that services nothing yet', async () => {
    const serviceTypes = await catalogue.listServiceTypes({
      dealershipId: fx.otherDealershipId,
    });

    expect(serviceTypes).toEqual([]);
  });
});
