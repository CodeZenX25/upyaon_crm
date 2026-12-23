import type { HealthData } from '@re-crm/shared';
import { pingDb } from '../lib/db';

export async function getHealth(): Promise<HealthData> {
  const dbUp = await pingDb();
  return {
    status: dbUp ? 'ok' : 'degraded',
    database: dbUp ? 'up' : 'down',
    timestamp: new Date().toISOString(),
  };
}
