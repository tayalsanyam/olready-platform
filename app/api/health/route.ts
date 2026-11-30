import { NextResponse } from 'next/server';
import { sql } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * For an uptime monitor: 200 when the site can reach its database and the database has every
 * migration this build expects; 503 when it cannot, or when `npm run db:migrate` has not been run.
 */
export async function GET() {
  const t = Date.now();
  const headers = { 'cache-control': 'no-store' };
  try {
    const [m] = await sql<{ latest: string | null }[]>`select max(name) as latest from public.mkt_migrations`;
    const db_ms = Date.now() - t;
    const want = process.env.SCHEMA_LATEST ?? '';
    const current = !want || (m?.latest ?? '') >= want;
    return NextResponse.json({ ok: current, db_ms, schema: current ? 'current' : 'behind' }, { status: current ? 200 : 503, headers });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers });
  }
}
