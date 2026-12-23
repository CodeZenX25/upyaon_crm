import type { HealthData } from '@re-crm/shared';
import { ERROR_CODES } from '@re-crm/shared';
import { pingDb } from '../lib/db';
import { ServiceUnavailableError } from '../lib/errors';

/** Throws ServiceUnavailableError (503, DB_UNAVAILABLE) when the database does not answer. */
export async function getHealth(): Promise<HealthData> {
  const dbUp = await pingDb();
  if (!dbUp) {
    throw new ServiceUnavailableError('Database connection failed', {
      code: ERROR_CODES.DB_UNAVAILABLE,
      details: { database: 'down' },
    });
  }
  return { status: 'ok', database: 'up', timestamp: new Date().toISOString() };
}
