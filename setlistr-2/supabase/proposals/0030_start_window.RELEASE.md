# 0030_start_window: release instructions (proposal; not applied)

This releases with #32 (`fix/booking-start-eligibility`) as one package. **Nothing here has been run on production.** Every production step below needs its own explicit approval.

## Identifier: `0030_start_window`
- Checked on 2026-12-12 across every branch and worktree, local and remote. The only other pending migration is the held catalogue work, `0029_catalogue_links` (+ `_reverse`).
- 0029 touches catalogue objects only (`performance_songs`, `user_songs`, the catalogue functions). It doesn't touch `start_scheduled_show`, `shows`, the start guards or `can_write_for`. 0029 and 0030 therefore don't depend on each other and can be applied in either order.
- Nothing is renumbered.
- Production has no `supabase_migrations` history table. As with 0028, an `0030_start_window.APPLIED.md` record is the history.

## What it changes
One check is added to `start_scheduled_show(uuid)`, only for a booking that hasn't started. It uses the same start window as the app. No grants change and no rows change.

| File | Purpose |
|---|---|
| `0030_start_window.sql` | The migration. Its first step stops unless the installed function's `md5(prosrc)` is the reviewed 0028 value `d339aa2c273952a0d643c2e8cfa1ac99`. |
| `0030_start_window.down.sql` | Restores the 0028 text, then checks the result is that md5. |
| `0030_start_window.preflight.sql` | Read-only catalogue checks: function, grants, guards and time zone names. No table rows are read. |

## Preflight on production: done 2026-12-12 (read-only)
- **How:** the Management API with `read_only: true`, catalogue only, no table rows.
- **Results:** recorded at the end of `0030_start_window.preflight.sql`.
- **Function:** installed text md5 `d339aa2c…`, same owner and properties. Matches.
- **Permission check and guards:** match.
- **Grants:** `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`. This differs from the local stack, which also grants `anon`, and matches 0020's intent. 0030 keeps these grants, so the post-check expects exactly this value.

## Mechanism: applies 0030 only
- **Endpoint:** `POST /v1/projects/{ref}/database/query`, the same channel as 0028. The body is the exact bytes of `0030_start_window.sql` from `main`, sent once, as `postgres`.
  - The endpoint runs only the SQL it is sent.
  - It doesn't read any migrations directory, so it can't apply held 0029.
  - It writes no ledger row.
- **Expected SHA-256 when applying:** `b022e1356903467162bac4998861e54249c6be8c4087f12e2dec1c551d56c52d`. Down: `d44604776e9a5d1da27beee3e2ec50043eae2d022ea852242c84d4f53c3e8c47`.
- **Never use `supabase db push`, `supabase migration up` or the CLI's `--linked` mode against production.**
  - The repo has no `supabase/config.toml` or linked project.
  - According to 0028's apply record (2026-10-26; not re-read since), production has no `supabase_migrations` history table.
  - A push would therefore treat every file in `migrations/` (0001–0028) as unapplied.

## Ledger vs. SQL objects
- **Ledger:** none is used. Applying 0030 before 0029 records nothing that 0029 or anything else depends on. 0029 would later be applied the same way, from its own file.
  - The ledger's absence is the 26 Oct observation. Confirming it today is one catalogue query, `to_regclass('supabase_migrations.schema_migrations')`, which isn't in this preflight and hasn't been run.
  - If a CLI ledger is ever adopted, it needs a baseline first (`supabase migration repair` for every applied file), whatever the order of 0029 and 0030.
- **SQL objects:** separate question, same answer. 0029 and 0030 share no functions, tables or triggers, so either can be applied first (see Identifier).

## When #33 merges
#33 contains only these proposal files; merging it changes no app code. It merges after #32 is live, immediately before the apply. The SQL that gets applied is then the merged file in `main`: check its SHA-256 against the value above before sending. After the apply, a small record PR copies it to `migrations/0030_start_window.sql` and adds `0030_start_window.APPLIED.md`, as `5fc97e8` did for 0028. The rollback file stays in `main` with it.

## Order
1. **Approvals** (see the end of this file).
2. **Release #32.** Merge it via GitHub → Vercel, then confirm production serves the merge commit and passes a signed-out smoke check.
   - Its route works with the current function (local, 0028: 33/33). It also maps 0030's refusal codes.
3. **Preflight again**, read-only, if anything has been released since 2026-12-12. **Stop on any difference** from the production results recorded in the preflight file. Never adjust production to make a check pass.
4. **Merge #33.** No app change. Confirm the SHA-256 of `main`'s `0030_start_window.sql`.
5. **Apply** that file as one transaction (mechanism above). Its md5 safety step stops it if the function has changed since the preflight.
6. **Post-check** with preflight step 7, read-only.
   - Expect md5 `256fcd69…`.
   - Expect proacl `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`.
   - Owner, SECURITY DEFINER, search_path and result type unchanged.
7. **Record PR:** `migrations/0030_start_window.sql` plus `0030_start_window.APPLIED.md`.
8. **App check, no production writes.** Production test bookings or starts need separate approval.

## Rollback
- **Full rollback (reverse order):**
  1. Run `0030_start_window.down.sql` from `main`, by the same mechanism. It must report md5 `d339aa2c…`, with proacl unchanged.
  2. Then revert #32 via PR (`git revert -m 1 <merge>`).
- **Either change can be rolled back alone.** Both combinations are safe:

| App route | Database function | Result (tested locally) |
|---|---|---|
| #32 | 0030 | **Target.** Out-of-window starts get a 409 naming the booking's date, including a booking changed between the route's check and the database call. Valid starts, rejoin and unfinished-show resume work. Nothing is written on refusal. 35/35. |
| #32 | 0028 (migration rolled back) | Today's state after #32. The app and route refuse out-of-window starts (33/33). Still open: a direct database call, or a booking edited during a start, can start it on the wrong date. |
| `main` (#32 reverted) | 0030 | **Safe, worse wording.** The old manager page still shows Start on an overdue booking. The database refuses it, and the old route answers "Could not start this show." (500). Nothing is written. Valid starts, rejoin and resume work (4/4). |
| `main` | 0028 | The original bug: an overdue or future booking starts on the wrong date. |

## Local test results (fictional accounts, local stack built to the production schema)
- **Direct database calls, as a band member:**
  - With 0028: a booking from 5 days ago and one 5 days ahead both start.
  - With 0030: both are refused. After-midnight sets, venue-local midnight, rejoin, resume and cancelled bookings behave as before.
  - Viewers, removed members and signed-out callers are refused either way. 13/13 fixed checks.
- **Race:** another session holds the booking's row lock while it changes the booking, and the route call waits on that lock.
  - With 0028: moved 5 days back or ahead, the booking starts (the gap).
  - With 0030: 409 `SHOW_DATE_PASSED` / `SHOW_NOT_YET` / `SHOW_TIMEZONE_INVALID`, with the booking's date or the edit instruction. Nothing is created.
- **Rule agreement:** the SQL window and the app rule agree in 5360/5360 time × zone cases.
- **Down migration and repeat runs:** the down restores the exact 0028 text with grants unchanged. A repeat apply stops at the safety step.

## Approvals needed
- [ ] Merge and deploy #32.
- [x] Run the read-only preflight on production (catalogue only): done 2026-12-12, all checks match the reviewed function.
- [ ] Merge #33 (proposal files only) after #32 is live.
- [ ] Apply 0030 on production, after preflight results match.
- [ ] Any production test booking or start (separate; not needed for release).
