-- ─────────────────────────────────────────────────────────────────────────────
-- NOT APPLIED YET (2026-12-30). Paste into the Supabase SQL editor and run once.
-- The app works without it; this only makes nearby searches cheaper.
--
-- events_near(): stop getting slower as the catalogue grows.
--
-- MEASURED 2026-12-30 at 210,475 rows, Vienna, 22 km: the old filter
--     (geom is null OR st_dwithin(geom, …))
-- made every call look up `geom is null` in the spatial index as well. That scan
-- reads 2,632 pages against 259 for the search itself, finds nothing (0 rows have
-- no position), and grows with the size of the whole table.
--
-- Distances also use the sphere instead of the spheroid. They only sort rows into
-- 10 km rings, and the app works out the exact distance for each card itself.
--
-- Same name, arguments and result, so nothing that calls it changes. To undo, run
-- it again with the old filter and without the two `false` arguments.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.events_near(
  in_lat double precision, in_lng double precision, in_radius_km double precision,
  in_categories text[], in_after timestamp with time zone, in_limit integer, in_offset integer)
returns setof events
language sql stable
set search_path to 'public', 'extensions'
as $function$
  select e.* from public.events e
  where e.expires_at > now()
    and (in_categories is null or e.category = any(in_categories))
    and (in_after is null or e.start_at is null or e.start_at >= in_after)
    and extensions.st_dwithin(
          e.geom,
          extensions.st_setsrid(extensions.st_makepoint(in_lng, in_lat), 4326)::extensions.geography,
          in_radius_km * 1000, false)
  order by
    -- Nearest 10km ring first, so the chosen city's OWN content always leads
    -- (a Baden user sees Baden before Vienna). Within a ring: soonest first.
    floor(extensions.st_distance(
            e.geom,
            extensions.st_setsrid(extensions.st_makepoint(in_lng, in_lat), 4326)::extensions.geography,
            false) / 10000) asc,
    case when e.start_at is null then 1 else 0 end,
    e.start_at asc nulls last,
    e.popularity desc,
    -- Places all tie on the lines above; without a last word on the order, two
    -- pages of the same list could repeat a card or skip one.
    e.id
  limit greatest(coalesce(in_limit, 8), 1)
  offset greatest(coalesce(in_offset, 0), 0);
$function$;
