import { HealthResponseSchema } from '@re-crm/shared';

export type HealthState = 'healthy' | 'unhealthy' | 'unreachable';

/** Calls GET /api/health (proxied to the API) and maps the result to a UI state. */
export async function fetchHealthState(signal?: AbortSignal): Promise<HealthState> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store', signal });
    const parsed = HealthResponseSchema.safeParse(await res.json());
    if (!parsed.success) return 'unreachable';
    if (parsed.data.success && parsed.data.data?.status === 'ok') return 'healthy';
    return 'unhealthy';
  } catch {
    return 'unreachable';
  }
}
