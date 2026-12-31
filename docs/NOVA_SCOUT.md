# Nova Scout — the app's own AI

Nova finds events and things to do by itself. Nothing in the app calls Claude,
GPT or any other company's AI. What it uses instead is small, trained by its own
work, and runs inside the normal server functions.

It is **not** a language model: it can't chat or write text. It reads websites,
decides what on them is an event, files it, and gets better at that.

## The three jobs

| Job | Schedule | What it does |
| --- | --- | --- |
| `/api/cron/scout` | every 30 min | visits town and village websites, reads their events |
| `/api/cron/atlas` | hourly | fills in and refreshes places: museums, castles, ski areas, beaches… |
| `/api/cron/photos` | hourly | looks for the real photo of events and places that have none |

All three need `CRON_SECRET`. The workflow **Grow the catalogue (manual)** runs
extra shifts back to back.

## The scout (`src/lib/scout/`)

`data/towns.json.gz` lists about 78,000 municipalities in 75 countries with their
official website. Each run takes two or more of 64 groups and:

1. **chooses** (`run.ts: priority`) — sites that had events come first, then towns
   near where people use the app, then countries whose sites repay a visit, with
   a share of chance so it keeps discovering;
2. **visits** (`visit.ts`) — honours `robots.txt`, opens at most five pages, and
   follows the links its model rates most likely to lead to a calendar;
3. **reads** (`readEvents.ts`, `dates.ts`) — schema.org data, iCal files, or plain
   lists of dates and titles in many languages;
4. **sorts out** (`topic.ts`) — bin collections, elections and office hours are not
   events;
5. **stores** what passes the same checks as every other source;
6. **remembers** (`memory.ts`, in Redis) — where the calendar was and when to
   return: 3 days after a good visit, up to 90 days after bad ones.

### What it learns

Three small models over hashed words, word pieces and known words (`model.ts`):

- **link** — which links lead to events. Lesson: where one link of a website led to the
  calendar, it was better than the ones beside it (`prefer`). Websites are never
  compared with each other: a town without events says nothing about the word "Events".
- **sense** — which titles are no event at all.
- **topic** — concert, match, market…?

The last two go to school (`school.ts`). They have:

- **a book**, `lessons.json`: about 1,500 real titles from town websites, sorted by hand,
  with words in many languages in `words.ts`;
- **notes**, in Redis: titles whose category the website itself named ("Kategorie:
  Konzert"). These grow with every run, up to 4,000.

Book and notes are studied again at the end of each run. It does **not** learn from its
own guesses: over 150 simulated runs that added nothing, and without the book it fell
from 80% right to 60%.

Plus the hit rate per country. `GET /api/cron/brain` (with the cron secret)
reports how much of everything it has seen, with a diary of the last 30 days.

It learns these things and nothing else: no data about people is used.

### What keeps it honest

- **Exam** (`exam.ts`) — about 820 titles from towns the book does not use, the same ones
  every run. It decides how sure the scout must be to call something "no event": at most
  five real events in a thousand may be lost. And it needs a reason: only a title that
  names town hall business (`soundsOfficial`) can be thrown out.
- **Undo** — compared with the best marks it ever had. A run that makes categories,
  non-events or links worse is forgotten.
- **Link test** — one website in five is never a lesson, only a question: would it have
  opened the right link first?
- **Fact check** (`check.ts`) — opens the pages of events in the next 8 days again.
  "Cancelled" right at the title removes the event; one new date in the page's
  published data moves it. A page that is missing or changed proves nothing: the
  event stays.
- **Brake** — it refuses to delete more than 80 of 1,000 stored entries at once.
- **Second chance** — raise `METHOD` in `memory.ts` when it learns to look better,
  and every town it gave up on is due again.

Log lines to watch: `[scout]`, `[scout/exam]`, `[scout/check]`, `[scout/undone]`.

### Making it better

The marks rise with real answers, so add sorted titles to `teach` in `lessons.json`, or
words to `words.ts`. Never copy from `exam`, and do not write words or rules after
reading it: the marks then look better than the scout is. To know where it stands, sort
a few hundred new titles first, look at its answers second, then move them into `exam`.
Measured that way on 2026-12-31: 72% of categories right (40% before).
A changed book, word list or exam sends the scout back to school by itself (`EDITION`).
Change what a title is turned into (`titleFeatures`), and `METHOD` in `memory.ts` must go up.

## The atlas (`src/lib/atlas/`)

`data/atlas.json.gz` holds 170,000 Wikidata ids of places with their own photo,
ordered so that every area gets its best places before any area gets its tenth.
Facts and photo are fetched fresh and refreshed every 60 days.

## Pictures

Never generated and never stock:

1. the post's own photo;
2. the designed cover, which is plainly not a photo.

No aerial pictures and no photos of the town in place of the event: both were tried,
and card after card showed roofs (removed 2026-12-31).

`/api/cron/photos` finds the missing ones. `pageHunt.ts` opens the page each event or
place came from, website by website, and `pagePhoto.ts` decides which picture is really
its own: in the page's content, not on the front page, not on another event's page,
large enough, and not a logo or a sheet of text. A row whose page has none is marked
(`looked`) and left alone for 30 days. The time left goes to `photoHunt.ts`, which asks
Wikimedia Commons. The feed shows what has a photo first (`photosFirst`). Log line:
`[photos/pages]`.

## Size

The free database plan holds 500 MB. `ROW_LIMIT` in `src/lib/eventsDb.ts` keeps the
table inside it. Near the limit the scout collects fewer days ahead, soonest first; at
the limit it goes on refreshing, checking and learning, and only towns near users may
add events (`NEAR_RESERVE`). On a bigger plan, raise `ROW_LIMIT`.

## Rebuilding the lists

`node scripts/build-seeds.mjs <folder>` reads query results saved from
<https://query.wikidata.org>:

- `L_<kind>.json` — `[qid, sitelinks, lat, lng, image file]` for every item of that
  kind (`?i wdt:P31/wdt:P279* wd:<class>`) with coordinates and an image;
- `T_<country qid>.json` — `[name, lat, lng, website, people]` for every
  municipality with an official website (`wdt:P856`), one query per type of
  municipality for large countries.
