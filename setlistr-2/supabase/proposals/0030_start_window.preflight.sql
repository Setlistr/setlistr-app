-- 0030 preflight: READ-ONLY checks to run on production before asking to
-- apply 0030_start_window.sql. NOT RUN YET. They read the database catalogue
-- only (function definitions, grants, time zone names): no table rows, no
-- user data. Each says what it settles and what the local test stack (built
-- to production's schema, 0028 applied) returned on 2026-12-12.
-- Every statement is a SELECT; run in a read-only transaction:
BEGIN READ ONLY;

-- 1. Exactly one start_scheduled_show, with no overloads. Settles that
--    CREATE OR REPLACE replaces the function the app calls, not a new overload.
--    Local: 1.
SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'start_scheduled_show';

-- 2. The installed function is the reviewed 0028 text, with the same
--    properties. 0030 replaces the whole body, so any difference (a later
--    hotfix, say) must be reviewed and merged into 0030 first. 0030 also
--    stops by itself when md5 differs (its first DO block).
--    Local: start_scheduled_show(uuid) | postgres | plpgsql | t (SECURITY DEFINER)
--    | v | {"search_path=\"\""} | TABLE(performance_id uuid, already_started boolean)
--    | d339aa2c273952a0d643c2e8cfa1ac99
SELECT p.oid::regprocedure, pg_get_userbyid(p.proowner) AS owner, l.lanname, p.prosecdef,
       p.provolatile, p.proconfig::text, pg_get_function_result(p.oid), md5(p.prosrc)
FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
WHERE p.oid = 'public.start_scheduled_show(uuid)'::regprocedure;

-- 3. Grants. Record these exactly: 0030 (CREATE OR REPLACE) keeps them, and
--    step 7 compares the same values after applying. Settles who can call it.
--    Expected: authenticated true (the start route calls it as the signed-in
--    user); service_role true. 0020 revoked anon and PUBLIC, but the local
--    stack shows anon true; the function refuses anon anyway
--    (NOT_AUTHENTICATED, tested). If production shows anon true, note it as a
--    separate finding; 0030 does not change grants.
--    Local: {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres};
--    anon t, authenticated t, service_role t, public f.
SELECT coalesce(proacl::text, '(default: PUBLIC execute)') FROM pg_proc
WHERE oid = 'public.start_scheduled_show(uuid)'::regprocedure;
SELECT r, has_function_privilege(r, 'public.start_scheduled_show(uuid)', 'EXECUTE')
FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r;
SELECT 'public', bool_or(a.grantee = 0) FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
WHERE p.oid = 'public.start_scheduled_show(uuid)'::regprocedure;

-- 4. The authorization helper and the raw-path guards 0030 relies on are the
--    tested ones. Settles: the function's caller check (can_write_for), the
--    status-change guard and the raw performance-insert guard are unchanged.
--    Local: can_write_for 6cd2b0b2884af8505d2e2eafde8ae585;
--    shows_enforce_schedule_start_guard → enforce_schedule_start_guard 9c8af57365ff8ba965c84b6cb87027d0;
--    performances_reject_scheduled_bypass → reject_performance_insert_for_scheduled_show 7fdad448b139e1fbbd683e9e6ed8707e;
--    both enabled (tgenabled O)
SELECT 'can_write_for', md5(prosrc) FROM pg_proc WHERE oid = 'public.can_write_for(uuid)'::regprocedure;
SELECT t.tgname, t.tgfoid::regproc, md5(p.prosrc), t.tgenabled
FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
WHERE t.tgrelid IN ('public.shows'::regclass, 'public.performances'::regclass)
  AND t.tgname IN ('shows_enforce_schedule_start_guard', 'performances_reject_scheduled_bypass')
ORDER BY t.tgname;

-- 5. Time zone names. Settles: 0030's zone check (pg_timezone_names) knows
--    the IANA zones bookings use.
--    Local: t | t | f. (Columns are named: unnamed, the two EXISTS columns
--    collapse into one in the API's JSON output.)
SELECT (SELECT count(*) FROM pg_catalog.pg_timezone_names) > 400 AS has_zone_list,
       EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = 'America/Toronto') AS has_toronto,
       EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = 'Not/AZone') AS has_fake_zone;

-- 6. Server version. Local: PostgreSQL 17.6.
SELECT version();

ROLLBACK;

-- 7. AFTER applying (read-only, run separately): the new text is installed
--    and nothing else about the function changed.
--    Expected: md5 256fcd6941acbc585777075edc96c5b3; owner, SECURITY DEFINER,
--    search_path, result type and every grant identical to steps 2 and 3
--    AS RECORDED ON PRODUCTION (below), i.e. proacl
--    {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}.
-- BEGIN READ ONLY;
-- SELECT pg_get_userbyid(proowner), prosecdef, proconfig::text, md5(prosrc), proacl::text
-- FROM pg_proc WHERE oid = 'public.start_scheduled_show(uuid)'::regprocedure;
-- ROLLBACK;

-- ── PRODUCTION RESULTS, 2026-12-12 (steps 1-6, Management API, read_only: true;
--    catalogue only, no table rows) ──────────────────────────────────────────
-- 1. 1                                                            MATCH
-- 2. start_scheduled_show(uuid) | postgres | plpgsql | true | v |
--    {"search_path=\"\""} | TABLE(performance_id uuid, already_started boolean) |
--    d339aa2c273952a0d643c2e8cfa1ac99                             MATCH (reviewed 0028 text)
-- 3. {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres};
--    anon false, authenticated true, service_role true, public false.
--    DIFFERS FROM LOCAL (local also grants anon), MATCHES 0020's intent
--    (anon and PUBLIC revoked). Not a blocker: 0030 keeps these grants.
-- 4. can_write_for 6cd2b0b2884af8505d2e2eafde8ae585; both guards with the
--    listed md5s, enabled (O)                                     MATCH
-- 5. true | true | false (run again with the column names above; the first
--    run's unnamed columns returned only the last EXISTS)         MATCH
-- 6. PostgreSQL 17.6 (compiled by gcc 13.2.0; local gcc 15.2.0)  MATCH (same server version)
