import type { Provider } from '@nestjs/common';
import { AppointmentRepositoryImplement } from '@modules/scheduling/implements/appointment-repository.implement.js';
import { BookingServiceImplement } from '@modules/scheduling/implements/booking-service.implement.js';
import {
  IAppointmentRepository,
  IBookingService,
} from '@modules/scheduling/scheduling.interface.js';

export const BookingService: Provider = {
  provide: IBookingService,
  useClass: BookingServiceImplement,
};

export const AppointmentRepository: Provider = {
  provide: IAppointmentRepository,
  useClass: AppointmentRepositoryImplement,
};
