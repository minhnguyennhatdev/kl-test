import { z } from 'zod';

export const dealershipViewSchema = z.object({
  id: z.guid(),
  name: z.string(),
  timezone: z.string(),
});

export type DealershipView = z.infer<typeof dealershipViewSchema>;

export const serviceTypeViewSchema = z.object({
  code: z.string(),
  name: z.string(),
  durationMinutes: z.number().int(),
  requiredSkills: z.array(z.string()),
  requiredCapabilities: z.array(z.string()),
});

export type ServiceTypeView = z.infer<typeof serviceTypeViewSchema>;

export const vehicleViewSchema = z.object({
  vin: z.string(),
  make: z.string(),
  model: z.string(),
  modelYear: z.number().int().nullable(),
  customerName: z.string(),
});

export type VehicleView = z.infer<typeof vehicleViewSchema>;

export const referenceQuerySchema = z.object({
  /**
   * Filters vehicles only — VIN, make, model or owner. The other two lists are
   * small and closed; vehicles are the one collection a real dealership cannot
   * put in a dropdown.
   */
  search: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type ReferenceQueryDto = z.infer<typeof referenceQuerySchema>;

export const referenceViewSchema = z.object({
  /** Always present: a caller has to discover a dealership before it can claim scope for one. */
  dealerships: z.array(dealershipViewSchema),
  /** The scoped dealership, or null when the caller sent no scope. */
  dealership: dealershipViewSchema.nullable(),
  serviceTypes: z.array(serviceTypeViewSchema),
  vehicles: z.array(vehicleViewSchema),
});

export type ReferenceView = z.infer<typeof referenceViewSchema>;
