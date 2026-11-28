import type { DataSource } from 'typeorm';
import { FixedClockImplement } from '@commons/modules/clock/implements/fixed-clock.implement.js';
import { NoopMetricsImplement } from '@commons/modules/metrics/implements/noop-metrics.implement.js';
import { AppointmentRepositoryImplement } from '@modules/scheduling/implements/appointment-repository.implement.js';
import { AvailabilityRepositoryImplement } from '@modules/scheduling/implements/availability-repository.implement.js';
import { AvailabilityServiceImplement } from '@modules/scheduling/implements/availability-service.implement.js';
import { BookingServiceImplement } from '@modules/scheduling/implements/booking-service.implement.js';

export interface SchedulingServices {
  repository: AppointmentRepositoryImplement;
  booking: BookingServiceImplement;
  availability: AvailabilityServiceImplement;
}

/** The real wiring, minus Nest. Integration suites exercise the same graph the module builds. */
export function schedulingServices(dataSource: DataSource, now: Date): SchedulingServices {
  const clock = new FixedClockImplement(now);
  const metrics = new NoopMetricsImplement();
  const repository = new AppointmentRepositoryImplement(dataSource);
  const availability = new AvailabilityServiceImplement(
    repository,
    new AvailabilityRepositoryImplement(dataSource),
    clock,
    metrics,
  );
  return {
    repository,
    availability,
    booking: new BookingServiceImplement(repository, clock, availability, metrics),
  };
}
