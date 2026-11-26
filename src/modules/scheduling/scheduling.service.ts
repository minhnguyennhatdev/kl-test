import type { Provider } from '@nestjs/common';
import { AppointmentRepositoryImplement } from '@modules/scheduling/implements/appointment-repository.implement.js';
import { AvailabilityRepositoryImplement } from '@modules/scheduling/implements/availability-repository.implement.js';
import { AvailabilityServiceImplement } from '@modules/scheduling/implements/availability-service.implement.js';
import { BookingServiceImplement } from '@modules/scheduling/implements/booking-service.implement.js';
import {
  IAppointmentRepository,
  IAvailabilityRepository,
  IAvailabilityService,
  IBookingService,
} from '@modules/scheduling/scheduling.interface.js';

export const BookingService: Provider = {
  provide: IBookingService,
  useClass: BookingServiceImplement,
};

export const AvailabilityService: Provider = {
  provide: IAvailabilityService,
  useClass: AvailabilityServiceImplement,
};

export const AppointmentRepository: Provider = {
  provide: IAppointmentRepository,
  useClass: AppointmentRepositoryImplement,
};

export const AvailabilityRepository: Provider = {
  provide: IAvailabilityRepository,
  useClass: AvailabilityRepositoryImplement,
};
