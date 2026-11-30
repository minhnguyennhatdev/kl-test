import type { ResourceCalendar } from '@modules/availability/domain/availability.js';
import type { OpeningSchedule } from '@modules/availability/domain/opening-hours.js';

/* ── queries ──────────────────────────────────────────────────────────────── */

export interface AvailabilitySearch {
  principalDealershipId?: string;
  dealershipId: string;
  serviceTypeCode: string;
  from: Date;
  to: Date;
  granularityMinutes?: number;
  limit?: number;
  offset?: number;
}

export interface NearestSearch {
  dealershipId: string;
  serviceTypeCode: string;
  around: Date;
  count: number;
}

/* ── the dealership's calendar ────────────────────────────────────────────── */

/** The dealership's time zone, turnaround buffer and opening hours. */
export type DealershipCalendar = Pick<ServiceContext, 'dealership' | 'schedule'>;

export type ServiceTypeSpec = ServiceContext['serviceType'];

/** Everything about the dealership and the job, with no vehicle attached. */
export interface ServiceContext {
  dealership: { id: string; timezone: string; turnaroundBufferMinutes: number };
  schedule: OpeningSchedule;
  serviceType: {
    id: string;
    code: string;
    name: string;
    durationMinutes: number;
    requiredSkills: string[];
    requiredCapabilities: string[];
  };
}

/* ── repository shapes ────────────────────────────────────────────────────── */

export interface ResourceCalendarQuery {
  dealershipId: string;
  windowRange: string;
  requiredSkills: string[];
  requiredCapabilities: string[];
}

export interface ResourceCalendars {
  technicians: ResourceCalendar[];
  bays: ResourceCalendar[];
}
