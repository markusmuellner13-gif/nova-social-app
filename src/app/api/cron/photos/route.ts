import { NextRequest, NextResponse } from 'next/server';
import { isCronRequest } from '@/lib/cronAuth';
import { dbWriteEnabled } from '@/lib/eventsDb';
import { loadLearnedTowns } from '@/lib/brain/towns';
import { huntOnPages } from '@/lib/pageHunt';
import { huntPhotos } from '@/lib/photoHunt';

// Looks for real photos of events and places that have none: first on their own
// pages (src/lib/pageHunt.ts), then, with the time left, on Wikimedia Commons for
// places without a website (src/lib/photoHunt.ts).
export const runtime = 'nodejs';
export const maxDuration = 300;

const BUDGET_MS = 270_000;
const WORTH_STARTING_MS = 80_000;

export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  if (!dbWriteEnabled) return NextResponse.json({ ok: false, note: 'DB writes disabled' });
  const end = Date.now() + BUDGET_MS;
  const pages = await huntOnPages(await loadLearnedTowns(80).catch(() => []), end);
  console.log(`[photos/pages] ${pages.waiting} waiting, ${pages.sites} websites, ${pages.looked} looked up, ${pages.found} photos found, ${pages.saved} saved`);
  const left = end - Date.now();
  if (left < WORTH_STARTING_MS) return NextResponse.json({ ok: true, pages });
  const commons = await huntPhotos(left);
  if (!commons.resting) console.log(`[photos] ${commons.looked} places, ${commons.found} photos found, ${commons.errors} errors${commons.lastError ? ` (${commons.lastError})` : ''}`);
  return NextResponse.json({ ok: true, pages, commons });
}
