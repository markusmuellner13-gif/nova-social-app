import { NextRequest, NextResponse } from 'next/server';
import { isCronRequest } from '@/lib/cronAuth';
import { countRows, dbWriteEnabled, NEAR_RESERVE, ROW_LIMIT } from '@/lib/eventsDb';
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
  // A full table is no reason to stop: events it knows are still refreshed, it goes
  // on learning, and towns near the app's users may use the reserve.
  const room = rows === null ? 2_000 : Math.max(0, ROW_LIMIT - rows);
  const nearRoom = rows === null ? 0 : Math.max(0, ROW_LIMIT + NEAR_RESERVE - Math.max(rows, ROW_LIMIT));
  const people = await loadLearnedTowns(80).catch(() => []);
  const report = await runScout({ budgetMs: BUDGET_MS, people, room, nearRoom });
  console.log(`[scout] ${report.visited} sites (${report.reachable} reached), ${report.productive} with events, ${report.written} written, ${report.takenBack} taken back, ${report.lessons} lessons, confidence ${report.confidence}, room ${room}, ${report.daysAhead} days ahead`);
  console.log(`[scout/check] ${JSON.stringify(report.checked)}`);
  console.log(`[scout/exam] categories right ${report.marks}, non-events recognised ${report.junk}, real events misjudged ${report.wrong}, right link first ${report.linkTest.first} of ${report.linkTest.asked}, ${report.told} answers from websites (${report.notes} noted)`);
  if (report.undone.length) console.warn(`[scout/undone] forgot this run's lessons about ${report.undone.join(' and ')}: they made it worse`);
  if (report.visited >= 40 && report.productive === 0) {
    console.error(`[scout/barren] ${report.visited} sites visited, no events found on any of them`);
  }
  return NextResponse.json({ ok: true, rows, ...report });
}
