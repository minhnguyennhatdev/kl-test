import type { AppointmentStatus } from '@modules/scheduling/domain/appointment-status.js';

export interface AppointmentView {
  id: string;
  dealershipId: string;
  status: AppointmentStatus;
  customer: { id: string; fullName: string };
  vehicle: { id: string; vin: string; make: string; model: string };
  serviceType: { code: string; name: string; durationMinutes: number };
  technician: { id: string; fullName: string };
  serviceBay: { id: string; name: string };
  serviceStartsAt: string;
  serviceEndsAt: string;
  /** End of the blocking range: the service plus the dealership's turnaround. */
  resourcesHeldUntil: string;
  createdAt: string;
}

export interface AppointmentViewSource {
  id: string;
  dealership_id: string;
  status: AppointmentStatus;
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
