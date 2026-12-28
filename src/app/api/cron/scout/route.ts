import { NextRequest, NextResponse } from 'next/server';
import { isCronRequest } from '@/lib/cronAuth';
import { countRows, dbWriteEnabled, ROW_LIMIT } from '@/lib/eventsDb';
import { loadLearnedTowns } from '@/lib/brain/towns';
import { runScout } from '@/lib/scout/run';

// Nova Scout's working shift: see src/lib/scout/run.ts. Runs from vercel.json;
// can also be started by hand with the cron secret.
export const runtime = 'nodejs';
export const maxDuration = 300;

const BUDGET_MS = 270_000;

export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  if (!dbWriteEnabled) return NextResponse.json({ ok: false, note: 'DB writes disabled' });

  const rows = await countRows();
  if (rows !== null && rows >= ROW_LIMIT) {
    // Not an error: the free database plan is full, so nothing may be added
    // until expired events have made room.
    console.warn(`[scout] database at its ${ROW_LIMIT} row limit (${rows}) — resting`);
    return NextResponse.json({ ok: true, resting: true, rows });
  }
  const people = await loadLearnedTowns(80).catch(() => []);
  const report = await runScout({ budgetMs: BUDGET_MS, people, room: rows === null ? 5_000 : ROW_LIMIT - rows });
  console.log(`[scout] ${report.visited} sites, ${report.productive} with events, ${report.written} written, ${report.lessons} lessons`);
  if (report.visited >= 40 && report.productive === 0) {
    console.error(`[scout/barren] ${report.visited} sites visited, no events found on any of them`);
  }
  return NextResponse.json({ ok: true, rows, ...report });
}
