-- 0030 (PROPOSAL, not applied anywhere): enforce a booking's start window
-- inside start_scheduled_show().
--
-- Why: draft PR #32 checks the window in the app and in the start route, but
-- start_scheduled_show() is granted to `authenticated` and callable directly
-- through the database API. Locally (prodschema stack, fictional accounts),
-- a band member called it directly and started a booking from five days ago
-- (performance dated that day) and one five days ahead. Viewers, removed
-- members and signed-out callers were already refused, and raw UPDATEs/
-- INSERTs are already blocked by the 0020 triggers; only the window was open.
--
-- What changes: one check in the 'scheduled' branch, before anything is
-- written. Everything else in the function is 0028's text unchanged
-- (marked 0030 where it differs). No grants change (CREATE OR REPLACE keeps
-- the existing ACL); no rows change.
--
-- Unaffected: rejoining or resuming a started show (status 'live' branch);
-- New show and recording uploads, which create their own shows and never
-- call this function; date-only bookings (still SHOW_NEEDS_START_TIME).
--
-- New errors (P0001): SHOW_DATE_PASSED, SHOW_NOT_YET, SHOW_TIMEZONE_INVALID.
-- The start route in #32 (38b15c0 and later) checks the window itself first
-- and maps these codes to the same 409 answers, so a booking that changes or
-- leaves its window between that check and this function is explained too.
-- An older route answers them with its generic "Could not start this show."
-- (500); nothing is written either way.
--
-- Preflight: 0030_start_window.preflight.sql (read-only). Release order,
-- rollback and compatibility: 0030_start_window.RELEASE.md.
-- Rollback: 0030_start_window.down.sql (restores 0028's function text).
BEGIN;

-- Stop if the deployed function is not the reviewed 0028 text.
DO $$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.start_scheduled_show(uuid)'::regprocedure)
     IS DISTINCT FROM 'd339aa2c273952a0d643c2e8cfa1ac99' THEN
    RAISE EXCEPTION '0030: start_scheduled_show differs from 0028; review before applying';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.start_scheduled_show(p_show_id uuid)
 RETURNS TABLE(performance_id uuid, already_started boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_show public.shows%ROWTYPE;
  v_venue public.venues%ROWTYPE;
  v_existing_perf public.performances%ROWTYPE;
  v_actor uuid := auth.uid();
  v_full_name text;
  v_artist_name text;
  v_display_name text;
  v_owner_full_name text;
  v_owner_artist_name text;
  v_performance_artist_name text;
  v_venue_date date;   -- 0030
  v_venue_today date;  -- 0030
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_show FROM public.shows WHERE id = p_show_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOW_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF public.can_write_for(v_show.created_by) IS NOT TRUE THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF v_show.status = 'scheduled' THEN
    IF v_show.venue_id IS NULL THEN
      RAISE EXCEPTION 'SHOW_MISSING_VENUE' USING ERRCODE = 'P0001';
    END IF;
    -- 0028: a date-only booking (imported, no start time yet) needs a time
    -- before capture can start; Schedule offers "Add a start time" instead.
    IF v_show.scheduled_at IS NULL THEN
      RAISE EXCEPTION 'SHOW_NEEDS_START_TIME' USING ERRCODE = 'P0001';
    END IF;
    -- 0030: the booking's start window, the same rule as the app
    -- (lib/tonightShows.ts startEligibility, the Tonight row): its venue-local
    -- date is today, or it starts within the next 12 hours, or it started
    -- within the last 6 hours. Outside it, the set would be recorded under
    -- the booking's date, not tonight's. Only an unstarted booking is
    -- checked: rejoining or resuming a started one ('live', below) is not.
    IF v_show.timezone IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_show.timezone) THEN
      RAISE EXCEPTION 'SHOW_TIMEZONE_INVALID' USING ERRCODE = 'P0001';
    END IF;
    v_venue_date := (v_show.scheduled_at AT TIME ZONE v_show.timezone)::date;
    v_venue_today := (now() AT TIME ZONE v_show.timezone)::date;
    IF v_venue_date <> v_venue_today
       AND v_show.scheduled_at NOT BETWEEN now() - interval '6 hours' AND now() + interval '12 hours' THEN
      IF v_show.scheduled_at < now() THEN
        RAISE EXCEPTION 'SHOW_DATE_PASSED' USING ERRCODE = 'P0001';
      END IF;
      RAISE EXCEPTION 'SHOW_NOT_YET' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_venue FROM public.venues WHERE id = v_show.venue_id;

    SELECT full_name, artist_name INTO v_full_name, v_artist_name
    FROM public.profiles WHERE id = v_actor;
    v_display_name := COALESCE(v_artist_name, v_full_name);

    -- performances.artist_name names the PERFORMING ARTIST (the show's
    -- owner) -- distinct from v_display_name above, which names whoever
    -- is physically starting it and only ever feeds captured_by_name.
    -- NULLIF/TRIM so a blank or whitespace-only name counts as missing,
    -- not a literal empty string silently stored.
    SELECT full_name, artist_name INTO v_owner_full_name, v_owner_artist_name
    FROM public.profiles WHERE id = v_show.created_by;
    v_performance_artist_name := COALESCE(NULLIF(TRIM(v_owner_artist_name), ''), NULLIF(TRIM(v_owner_full_name), ''));
    IF v_performance_artist_name IS NULL THEN
      RAISE EXCEPTION 'SHOW_OWNER_MISSING_NAME' USING ERRCODE = 'P0001';
    END IF;

    -- Must be set BEFORE the performances INSERT below, not just before
    -- the shows UPDATE that follows it — performances_reject_scheduled_
    -- bypass (the raw-INSERT guard) checks this same flag on INSERT.
    PERFORM set_config('app.allow_schedule_start', 'true', true);

    INSERT INTO public.performances (
      show_id, user_id, performance_date, venue_name, venue_id, city, country,
      status, started_at, started_by, captured_by, captured_by_name,
      venue_latitude, venue_longitude, artist_name
    ) VALUES (
      v_show.id, v_show.created_by,
      -- Scheduled calendar date, in the show's own stored timezone --
      -- deliberately independent of started_at below (see the app-layer
      -- note on preserving scheduled-vs-actual timing).
      COALESCE(v_show.local_date, (v_show.scheduled_at AT TIME ZONE v_show.timezone)::date, CURRENT_DATE),  -- 0028: local_date first
      COALESCE(v_venue.name, 'Unknown Venue'), v_show.venue_id, v_venue.city, v_venue.country,
      'live', now(), v_actor,
      CASE WHEN v_actor = v_show.created_by THEN NULL ELSE v_actor END,
      CASE WHEN v_actor = v_show.created_by THEN NULL ELSE v_display_name END,
      v_venue.latitude, v_venue.longitude, v_performance_artist_name
    ) RETURNING id INTO performance_id;

    UPDATE public.shows SET status = 'live', started_at = now() WHERE id = v_show.id;
    PERFORM set_config('app.allow_schedule_start', 'false', true);

    already_started := false;
    RETURN NEXT; RETURN;
  END IF;

  IF v_show.status = 'live' THEN
    SELECT * INTO v_existing_perf FROM public.performances WHERE show_id = v_show.id ORDER BY created_at ASC LIMIT 1;
    IF FOUND AND v_existing_perf.started_by = v_actor THEN
      performance_id := v_existing_perf.id; already_started := true;
      RETURN NEXT; RETURN;
    END IF;
    RAISE EXCEPTION 'ALREADY_STARTED_BY_OTHER' USING ERRCODE = '40001';
  END IF;

  -- 0028: listings can't be started.
  IF v_show.status = 'listed' THEN
    RAISE EXCEPTION 'SHOW_NOT_STARTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF v_show.status = 'completed' THEN
    RAISE EXCEPTION 'SHOW_ALREADY_COMPLETED' USING ERRCODE = 'P0001';
  END IF;

  RAISE EXCEPTION 'SHOW_CANCELLED' USING ERRCODE = 'P0001';
END;
$function$
;

COMMIT;
