import { z } from 'zod';

/** Standard API envelope: { success, data, error: { code, message, details } }. */
export const ApiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export interface ApiResponse<T> {
  success: boolean;
  data: T | null;
  error: ApiError | null;
}

export const ok = <T>(data: T): ApiResponse<T> => ({ success: true, data, error: null });

export const fail = (code: string, message: string, details?: unknown): ApiResponse<never> => ({
  success: false,
  data: null,
  error: { code, message, details },
});

export const HealthDataSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  database: z.enum(['up', 'down']),
  timestamp: z.string(),
});
export type HealthData = z.infer<typeof HealthDataSchema>;

export const HealthResponseSchema = z.object({
  success: z.boolean(),
  data: HealthDataSchema.nullable(),
  error: ApiErrorSchema.nullable(),
});
