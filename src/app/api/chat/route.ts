import { NextRequest, NextResponse } from 'next/server';
import { answerLocally, parseIntent } from '@/lib/novaBrain';
import { answerTrip, answerFromLive } from '@/lib/brain/assistant';
import type { ApiPost } from '@/lib/sources/shared';
import { resolveRequestGeo } from '@/lib/sources/geocode';
import { appOrigin } from '@/lib/appOrigin';

// Hard caps — nobody types a question this long; a script does.
const MAX_MESSAGE_LEN = 1000;
const MAX_CITY_LEN    = 80;

export async function POST(request: NextRequest) {
  let body: { message?: string; city?: string; country?: string; lat?: number; lng?: number };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ reply: 'Something went wrong reading your message. Try again! 🔄' }, { status: 400 });
  }

  const rawMessage = typeof body.message === 'string' ? body.message : '';
  // Reject obviously abusive payloads outright (cheaper than reading them).
  if (rawMessage.length > 4000) {
    return NextResponse.json({ reply: 'That message is a bit too long — try a shorter question! ✂️' }, { status: 413 });
  }

  const message = rawMessage.trim().slice(0, MAX_MESSAGE_LEN);
  const city    = typeof body.city === 'string'    ? body.city.slice(0, MAX_CITY_LEN).replace(/[<>{}]/g, '')    : undefined;
  const country = typeof body.country === 'string' ? body.country.slice(0, MAX_CITY_LEN).replace(/[<>{}]/g, '') : undefined;

  if (!message) {
    return NextResponse.json({ reply: 'What city or event are you curious about? 🌍' });
  }

  // ── Nova Brain (FREE) — answer from our own events DB first ───────────────
  // Resolve coordinates (explicit → IP-geo → city) so the brain can run its geo
  // query. This costs nothing and is usually all we need.
  let lat = typeof body.lat === 'number' ? body.lat : NaN;
  let lng = typeof body.lng === 'number' ? body.lng : NaN;
  let resolvedCity = city;
  try {
    const geo = await resolveRequestGeo(
      request.headers,
      Number.isFinite(lat) ? String(lat) : null,
      Number.isFinite(lng) ? String(lng) : null,
      city ?? '', country ?? '',
    );
    lat = geo.lat; lng = geo.lng; resolvedCity = geo.city || city;
  } catch { /* keep what we had */ }

  const origin = appOrigin(request);

  // ── Trip planning ─────────────────────────────────────────────────────────
  // "I'm going to Rome in three weeks — what's worth seeing?" is a different
  // question from "what's on tonight", and it is half of what this app is for.
  // Answered first, because a trip question mentioning a city would otherwise be
  // handled as a query about the user's current one.
  try {
    const trip = await answerTrip(message, origin, { lat, lng, city: resolvedCity ?? '', country: country ?? '' });
    if (trip) return NextResponse.json({ reply: trip.reply, source: 'nova_trip', city: trip.city });
  } catch (err) {
    console.error('[chat/trip]', err);
  }

  try {
    const local = await answerLocally({ message, city: resolvedCity, country, lat, lng });
    if (local.used && local.reply) {
      return NextResponse.json({ reply: local.reply, source: 'nova_brain' });
    }
  } catch (err) {
    console.error('[chat/brain]', err);
  }

  // ── Live fallback — the fix for "works in Vienna only" ────────────────────
  // Our DB doesn't cover this city yet. Rather than giving up (and blaming the
  // network for it), ask the app's own feed — the same pipeline the Discover tab
  // uses — and answer from that. It also write-throughs to the DB, so the next
  // person asking about this city gets an instant answer.
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) {
    try {
      const intent = parseIntent(message);
      const posts = await answerFromLive(
        origin,
        { lat, lng, city: resolvedCity ?? '', country: country ?? '' },
        intent.categories,
        intent.window,
      );
      if (posts.length > 0) {
        return NextResponse.json({
          reply: composeLiveReply(posts, resolvedCity ?? 'your area'),
          source: 'nova_live',
        });
      }
    } catch (err) {
      console.error('[chat/live]', err);
    }
  }

  // Nothing in the database and nothing live: say so, and say what works.
  const cityHint = resolvedCity ? ` in ${resolvedCity}` : '';
  return NextResponse.json({
    reply: `Our live listings${cityHint} are still growing — I don't have a match for that yet. Try browsing the **Events tab** for what's on nearby, or ask me something like:\n• "Best rooftop bars${cityHint}?"\n• "Any markets this weekend?"\n• "Live music spots${cityHint}?" 🎉`,
    source: 'nova_brain',
  });
}

/** Turn live feed results into the same shape of answer the DB path gives. */
function composeLiveReply(posts: ApiPost[], city: string): string {
  const lines: string[] = [`Here's what I'm seeing in ${city}: ✨`, ''];
  for (const p of posts.slice(0, 5)) {
    const title = (p.caption?.split('\n')[0] ?? '').slice(0, 74);
    const when = p.eventDateRaw
      ? new Date(`${p.eventDateRaw}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
      : null;
    lines.push(`• *${title}*`);
    if (when) lines.push(`   📅 ${when}`);
    if (p.eventVenue || p.location?.name) lines.push(`   📍 ${(p.eventVenue || p.location?.name || '').slice(0, 70)}`);
    if (p.eventUrl) lines.push(`   🔗 ${p.eventUrl}`);
  }
  lines.push('', 'Open the Discover tab for the full list — and ask me about a city you\'re travelling to and I\'ll plan it out. 🧭');
  return lines.join('\n');
}
