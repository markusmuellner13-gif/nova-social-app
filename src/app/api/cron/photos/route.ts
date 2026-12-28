import { NextRequest, NextResponse } from 'next/server';
import { isCronRequest } from '@/lib/cronAuth';
import { dbWriteEnabled } from '@/lib/eventsDb';
import { huntPhotos } from '@/lib/photoHunt';

// Looks for real photos of places that have none: see src/lib/photoHunt.ts. Once
// it has been through all of them it rests for two weeks.
export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  if (!dbWriteEnabled) return NextResponse.json({ ok: false, note: 'DB writes disabled' });
  const report = await huntPhotos(270_000);
  if (!report.resting) console.log(`[photos] ${report.looked} places, ${report.found} photos found, ${report.errors} errors${report.lastError ? ` (${report.lastError})` : ''}`);
  return NextResponse.json({ ok: true, ...report });
}
