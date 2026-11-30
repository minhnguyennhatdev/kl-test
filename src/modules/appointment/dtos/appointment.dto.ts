import { z } from 'zod';
import { pageViewSchema } from '@commons/dtos/pagination.dto.js';
import { APPOINTMENT_STATUSES } from '@modules/appointment/domain/appointment-status.js';

/**
 * The response contract, as a schema rather than an interface, because the
 * OpenAPI document is generated from it and `AppointmentView` is `z.infer` of it.
 * Changing one without the other is a compile error, which is the only kind of
 * "the spec matches the code" guarantee worth having.
 */
export const appointmentViewSchema = z.object({
  id: z.guid(),
  dealershipId: z.guid(),
  status: z.enum(APPOINTMENT_STATUSES),
  customer: z.object({ id: z.guid(), fullName: z.string() }),
  vehicle: z.object({
    id: z.guid(),
    vin: z.string(),
    make: z.string(),
    model: z.string(),
  }),
  serviceType: z.object({
    code: z.string(),
    name: z.string(),
    durationMinutes: z.number().int(),
  }),
  technician: z.object({ id: z.guid(), fullName: z.string() }),
  serviceBay: z.object({ id: z.guid(), name: z.string() }),
  serviceStartsAt: z.iso.datetime(),
  serviceEndsAt: z.iso.datetime(),
  /** End of the blocking range: the service plus the dealership's turnaround. */
  resourcesHeldUntil: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});

export type AppointmentView = z.infer<typeof appointmentViewSchema>;

export const appointmentListSchema = z.object({
  appointments: z.array(appointmentViewSchema),
  page: pageViewSchema,
});

export type AppointmentList = z.infer<typeof appointmentListSchema>;

export const rescheduleResultSchema = z.object({
  appointment: appointmentViewSchema,
  movedFrom: z.object({
    serviceStartsAt: z.iso.datetime(),
    serviceEndsAt: z.iso.datetime(),
  }),
});

export interface AppointmentViewSource {
  id: string;
  dealership_id: string;
  status: (typeof APPOINTMENT_STATUSES)[number];
  customer_id: string;
  customer_name: string;
  vehicle_id: string;
  vin: string;
  make: string;
  model: string;
  service_type_code: string;
  service_type_name: string;
  duration_minutes: number;
  technician_id: string;
  technician_name: string;
  service_bay_id: string;
  service_bay_name: string;
  service_starts_at: Date;
  service_ends_at: Date;
  resources_held_until: Date;
  created_at: Date;
}

export function toAppointmentView(row: AppointmentViewSource): AppointmentView {
  return {
    id: row.id,
    dealershipId: row.dealership_id,
    status: row.status,
    customer: { id: row.customer_id, fullName: row.customer_name },
    vehicle: { id: row.vehicle_id, vin: row.vin, make: row.make, model: row.model },
    serviceType: {
      code: row.service_type_code,
      name: row.service_type_name,
      durationMinutes: row.duration_minutes,
    },
    technician: { id: row.technician_id, fullName: row.technician_name },
    serviceBay: { id: row.service_bay_id, name: row.service_bay_name },
    serviceStartsAt: row.service_starts_at.toISOString(),
    serviceEndsAt: row.service_ends_at.toISOString(),
    resourcesHeldUntil: row.resources_held_until.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}
