import { NextResponse } from 'next/server';
import { fail, ok } from '@re-crm/shared';
import { getHealth } from '../../../services/health.service';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  const headers = { 'Cache-Control': 'no-store' };
  const health = await getHealth();
  if (health.status === 'ok') {
    return NextResponse.json(ok(health), { status: 200, headers });
  }
  return NextResponse.json(
    { ...fail('DB_UNAVAILABLE', 'Database connection failed', { database: health.database }) },
    { status: 503, headers },
  );
}
