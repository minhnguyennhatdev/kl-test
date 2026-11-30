import type { DataSource } from 'typeorm';
import { AppointmentRepository } from '@modules/scheduling/appointment.repository.js';
import { AvailabilityRepository } from '@modules/scheduling/availability.repository.js';
import { AvailabilityService } from '@modules/scheduling/availability.service.js';
import { BookingService } from '@modules/scheduling/booking.service.js';
import { FixedClock } from '@tests/support/fixed-clock.js';
import { noopMetrics } from '@tests/support/noop-metrics.js';

export interface SchedulingServices {
  repository: AppointmentRepository;
  booking: BookingService;
  availability: AvailabilityService;
}

/** The real wiring, minus Nest. Integration suites exercise the same graph the module builds. */
export function schedulingServices(dataSource: DataSource, now: Date): SchedulingServices {
  const clock = new FixedClock(now);
  const metrics = noopMetrics();
  const repository = new AppointmentRepository(dataSource);
  const availability = new AvailabilityService(
    repository,
    new AvailabilityRepository(dataSource),
    clock,
    metrics,
  );
  return {
    repository,
    availability,
    booking: new BookingService(repository, clock, availability, metrics),
  };
}
