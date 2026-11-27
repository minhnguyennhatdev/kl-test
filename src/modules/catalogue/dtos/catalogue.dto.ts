import { z } from 'zod';

// z.guid() rather than z.uuid(), for the reason given in book-appointment.dto.ts.
export const dealershipIdSchema = z.guid();

export const dealershipViewSchema = z.object({
  id: z.guid(),
  name: z.string(),
  timezone: z.string(),
});

export type DealershipView = z.infer<typeof dealershipViewSchema>;

export const dealershipListSchema = z.object({
  dealerships: z.array(dealershipViewSchema),
});

export type DealershipList = z.infer<typeof dealershipListSchema>;

export const serviceTypeViewSchema = z.object({
  code: z.string(),
  name: z.string(),
  durationMinutes: z.number().int(),
  requiredSkills: z.array(z.string()),
  requiredCapabilities: z.array(z.string()),
});

export type ServiceTypeView = z.infer<typeof serviceTypeViewSchema>;

export const serviceTypeListSchema = z.object({
  serviceTypes: z.array(serviceTypeViewSchema),
});

export type ServiceTypeList = z.infer<typeof serviceTypeListSchema>;

export const vehicleViewSchema = z.object({
  vin: z.string(),
  make: z.string(),
  model: z.string(),
  modelYear: z.number().int().nullable(),
  customerName: z.string(),
});

export type VehicleView = z.infer<typeof vehicleViewSchema>;

export const vehicleListSchema = z.object({
  vehicles: z.array(vehicleViewSchema),
});

export type VehicleList = z.infer<typeof vehicleListSchema>;

export const vehicleQuerySchema = z.object({
  search: z.string().trim().min(1).max(64).optional(),
  /**
   * A real aftersales database holds far more vehicles than any picker wants.
   * The bound is the honest part of this endpoint: callers search, they do not
   * enumerate.
   */
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type VehicleQueryDto = z.infer<typeof vehicleQuerySchema>;
