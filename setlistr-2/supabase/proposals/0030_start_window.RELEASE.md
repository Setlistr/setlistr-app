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

## Order
1. **Approvals** (see the end of this file).
2. **Release #32 first.** Merge it via GitHub → Vercel, then confirm production serves the merge commit.
   - Its route works with the current function (local, 0028: 33/33). It also maps 0030's refusal codes, so it's ready before the migration.
3. **Preflight.** Run `0030_start_window.preflight.sql` on production as written (`BEGIN READ ONLY … ROLLBACK`).
   - Compare every result with the expected values in its comments.
   - **Stop on any difference**, especially the step 2 md5, the step 3 grants or the step 4 guards.
   - Record the step 3 grants exactly.
4. **Apply** `0030_start_window.sql` as one transaction, through the same channel as 0028 (Management API query endpoint, as `postgres`).
   - Its md5 safety step stops it if the function differs from the reviewed text.
   - A second run also stops there.
5. **Verify** with preflight step 7, read-only.
   - Expect md5 `256fcd6941acbc585777075edc96c5b3`.
   - Owner, SECURITY DEFINER, search_path, result type and grants must be identical to step 3.
   - Write `0030_start_window.APPLIED.md`.
6. **App check, no production writes.** Production test bookings or starts need separate approval. Without that approval, rely on the local results below.

## Rollback
- **Full rollback (reverse order):**
  1. Run `0030_start_window.down.sql`. It must report md5 `d339aa2c…`; check that the grants are unchanged.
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
- [ ] Run the read-only preflight on production (catalogue only).
- [ ] Apply 0030 on production, after preflight results match.
- [ ] Any production test booking or start (separate; not needed for release).
