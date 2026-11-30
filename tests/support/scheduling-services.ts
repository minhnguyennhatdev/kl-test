import type { DataSource } from 'typeorm';
import { AppointmentRepository } from '@modules/appointment/appointment.repository.js';
import { AvailabilityRepository } from '@modules/availability/availability.repository.js';
import { AvailabilityService } from '@modules/availability/availability.service.js';
import { AppointmentService } from '@modules/appointment/appointment.service.js';
import { FixedClock } from '@tests/support/fixed-clock.js';
import { noopMetrics } from '@tests/support/noop-metrics.js';

export interface SchedulingServices {
  repository: AppointmentRepository;
  appointments: AppointmentService;
  availability: AvailabilityService;
}

/** The real wiring, minus Nest. Integration suites exercise the same graph the module builds. */
export function schedulingServices(dataSource: DataSource, now: Date): SchedulingServices {
  const clock = new FixedClock(now);
  const metrics = noopMetrics();
  const repository = new AppointmentRepository(dataSource);
  const availability = new AvailabilityService(
    new AvailabilityRepository(dataSource),
    clock,
    metrics,
  );
  return {
    repository,
    availability,
    appointments: new AppointmentService(repository, clock, availability, metrics),
  };
}
