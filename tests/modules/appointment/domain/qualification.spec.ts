import { describe, expect, it } from 'vitest';
import {
  holdsAll,
  isCapable,
  isQualified,
  missingFrom,
} from '@modules/appointment/domain/qualification.js';

describe('qualification matching', () => {
  const evBatteryCheck = {
    requiredSkills: ['EV_HV'],
    requiredCapabilities: ['EV_CHARGER', 'HV_SAFE_ZONE'],
  };

  it('A3 · accepts only a technician holding every required skill', () => {
    expect(isQualified({ skills: ['GENERAL', 'DIAGNOSTICS', 'EV_HV'] }, evBatteryCheck)).toBe(true);
    expect(isQualified({ skills: ['GENERAL', 'DIAGNOSTICS'] }, evBatteryCheck)).toBe(false);
  });

  it('A3 · accepts only a bay with every required capability', () => {
    expect(
      isCapable({ capabilities: ['LIFT', 'EV_CHARGER', 'HV_SAFE_ZONE'] }, evBatteryCheck),
    ).toBe(true);
    // A charger but no high-voltage safe zone is not enough.
    expect(isCapable({ capabilities: ['LIFT', 'EV_CHARGER'] }, evBatteryCheck)).toBe(false);
  });

  it('treats a service with no requirements as satisfied by anyone', () => {
    expect(isQualified({ skills: [] }, { requiredSkills: [] })).toBe(true);
    expect(isCapable({ capabilities: [] }, { requiredCapabilities: [] })).toBe(true);
  });

  it('ignores case and surrounding whitespace, so seed data cannot silently miss', () => {
    expect(holdsAll(['ev_hv'], [' EV_HV '])).toBe(true);
    expect(holdsAll(['MOT'], ['mot', 'general'])).toBe(true);
  });

  it('reports what is missing, sorted, for the error response', () => {
    expect(missingFrom(['EV_CHARGER', 'HV_SAFE_ZONE', 'LIFT'], ['LIFT'])).toEqual([
      'EV_CHARGER',
      'HV_SAFE_ZONE',
    ]);
    expect(missingFrom(['LIFT'], ['LIFT', 'ALIGNMENT_RIG'])).toEqual([]);
  });

  it('does not care about extra skills the technician happens to hold', () => {
    expect(
      isQualified({ skills: ['EV_HV', 'MOT', 'BODYWORK'] }, { requiredSkills: ['EV_HV'] }),
    ).toBe(true);
  });
});
