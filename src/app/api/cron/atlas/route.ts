import { NextRequest, NextResponse } from 'next/server';
import { isCronRequest } from '@/lib/cronAuth';
import { countRows, dbWriteEnabled, ROW_LIMIT } from '@/lib/eventsDb';
import { runAtlas } from '@/lib/atlas/run';

// Fills and refreshes the world's places: see src/lib/atlas/run.ts. Once the list
// is done the hourly call returns at once until the next refresh is due.
export const runtime = 'nodejs';
export const maxDuration = 300;

const BUDGET_MS = 270_000;
/** Places leave this much room for events, which are what people come for. */
const KEPT_FOR_EVENTS = 60_000;

export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  if (!dbWriteEnabled) return NextResponse.json({ ok: false, note: 'DB writes disabled' });
  const rows = await countRows();
  const room = ROW_LIMIT - KEPT_FOR_EVENTS - (rows ?? 0);
  if (room <= 0) return NextResponse.json({ ok: true, resting: true, rows });
  const from = Number(request.nextUrl.searchParams.get('from') ?? NaN);
  const report = await runAtlas({ budgetMs: BUDGET_MS, room, from: Number.isInteger(from) ? from : undefined });
  if (report.errors.length) console.error(`[atlas] ${report.errors.length} batches failed: ${report.errors[0]}`);
  return NextResponse.json({ ok: true, rows, ...report });
}
