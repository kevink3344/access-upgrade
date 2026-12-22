# School Cash matching — repeated workshop names

**From:** Item names resolve to the latest workshop with a matching name
**To:** Item names resolve to the workshop *session* the item is actually for, and a name that
matches several sessions is never auto-accepted
**Prepared:** 2026-12-21
**Status:** Implemented. Matcher fixed, applied data corrected by migration 044, staged imports
re-resolved (see §8).

**Related:** [School Cash matching](./school-cash-matching.md) · [School Cash workshop resolution](../features/school-cash-production.md) · migrations `016`–`018`

---

## 1. The symptom

A handwriting workshop on **1/12/2026** has nobody signed up, but the fall participants show up
as registered on it. The same thing is happening on other repeated names.

Concretely, from the live database:

| WorkshopID | Code | Start date | Registrations | Note |
| --- | --- | --- | --- | --- |
| 2909 | TPB2622 | 2025-10-09 | 4 | |
| 2910 | TPB2630 | 2026-01-15 | 4 | |
| 2928 | TPB2767 | 2026-09-15 | 3 | the real 9/15 session |
| **2992** | **TPB2777** | **2027-01-12** | **2** | both created by School Cash |

`Handwriting: The Building Blocks- 9/15/26` is one School Cash item. It resolved to **2992
(2027-01-12)** — the latest session with that name — and the two 9/15 purchases were applied
there. The two real 9/15 registrations (Anna Lee Paschal, Kathy Kalmbach) already existed and
were already paid, so the matcher saw "not enrolled in this workshop" and **created duplicate
registrations on 2992** instead of recognising them as the same people.

That is the "fall participants showing up as registered on 1/12".

## 2. Root cause

Workshop **names are not unique**. 25 workshop names have more than one 2026+ session, and some
have 40+ across all years (e.g. `A Guided Observation of the Demonstration Preschool Classroom
(DPS)` has 159 workshops). The matcher resolves an item to a workshop by **name similarity
only**, and never looks at the date.

The relevant code:

| Where | What it does |
| --- | --- |
| [`bestWorkshop`](../../apps/api/src/services/schoolcash.ts) | Scores every workshop with `nameSimilarity(itemName, workshopName)` and returns the first with the highest score. No date input. |
| [`buildItems`](../../apps/api/src/routes/schoolcash.ts) | Auto-accepts any suggestion scoring `>= NAME_MATCH_THRESHOLD` (0.6). |
| [`allWorkshops`](../../apps/api/src/routes/schoolcash.ts) | Orders by `StartDate DESC, WorkshopID DESC`. |

When several sessions tie at score 1.0, the **latest one wins** — `allWorkshops` returns them
newest-first and `bestWorkshop` keeps the first strict improvement. That is the whole bug.

The date *is* in the vendor item name — `9/15/26`, `10/1`, `10/29`, `12/10`, `1/28/27` — but
[`normaliseItemName`](../../apps/api/src/services/schoolcash.ts) strips it before matching, and
nothing reads it back.

## 3. Scope of the damage

Not isolated to Handwriting. In the latest import (**416**, staged 2026-12-15), **16 items**
auto-resolved to a workshop whose name has multiple 2026+ sessions:

| Item name | Resolved to | Sessions with that name (2026+) |
| --- | --- | --- |
| A Guided Observation of the Blended Classroom (BC) | 3023 · 2027-05-04 | 9 |
| A Guided Observation of the Demonstration Preschool Classroom (DPS) | 3005 · 2027-03-09 | 7 |
| Designing Playful Learning Experiences… | 3007 · 2027-03-15 | 3 |
| From Chaos to Calm: Guiding Your Child Towards Self-Regulation | 3013 · 2027-04-08 | 3 |
| Handwriting: The Building Blocks | 2992 · 2027-01-12 | 3 |
| Helping Your Young Child Navigate Fears & Anxieties | 3008 · 2027-03-16 | 3 |
| Recognizing and Sharing Developmental Concerns… | 2999 · 2027-02-09 | 3 |
| Taming the "No!" Phase… | 3026 · 2027-05-12 | 3 |
| Adult Positive Language… | 3006 · 2027-03-11 | 2 |
| Beyond the Battle… | 2948 · 2026-10-19 | 2 |
| Building a Secure Bond… | 2996 · 2027-02-03 | 2 |
| Managing Emotions: Decoding Student Behavior | 3018 · 2027-04-20 | 2 |
| Positive Solutions for Families - The Power of Routines | 2991 · 2027-01-11 | 2 |
| Sensory Processing and Self-Regulation | 3025 · 2027-05-06 | 2 |
| … plus 2 more | | |

In the applied import (**212**, 65 payments applied), **11 DPS payments** landed on the
2027-03-09 session while the CSV names them `10/1`, `10/29`, `12/10` and `1/28/27` — four
different real sessions (2937, 2957, 2970, 2995). The 2 Handwriting payments landed on 2992
instead of 2928. `Sensory Processing and Self-Regulation` payments landed on 3025 (2027-05-06)
when the 2026-12-01 session (2967) is the one the October purchases were for.

Every one of these is the same failure: a name that maps to several sessions, resolved to the
newest.

## 4. What "correct" looks like

The vendor item name carries the session date. The workshop carries `StartDate`. The fix is to
use both:

1. **Extract the session date** from the item name before normalising
   (`Handwriting: The Building Blocks- 9/15/26` → `2026-09-15`).
2. **Disambiguate by date** in `bestWorkshop`: when several workshops tie on name score, prefer
   the one whose `StartDate` matches the extracted date.
3. **Never auto-resolve an ambiguous name.** If a name maps to more than one session and the
   date does not pick exactly one, leave it unresolved for the admin — the step-1 screen
   already has a picker that lists every session with its code and date.
4. **Fix what has already been applied** (see §5).

## 5. Cleanup of applied data

The following payments were applied to the wrong session and need to move:

| Import | Rows | Currently on | Should be on |
| --- | --- | --- | --- |
| 212 | 959–967 (DPS, 11 rows) | 3005 · 2027-03-09 | 2937 (10/1), 2957 (10/29), 2970 (12/10), 2995 (1/28/27) |
| 212 | 1022–1023 (Handwriting, 2 rows) | 2992 · 2027-01-12 | 2928 · 2026-09-15 |
| 212 | 1040–1048 (Sensory, 9 rows) | 3025 · 2027-05-06 | 2967 · 2026-12-01 |

Plus the duplicate registrations created on 2992 for Anna Lee Paschal and Kathy Kalmbach
(RegistrationIDs 767360, 767361) — those two people already had paid registrations on 2928
(766998, 767013). The duplicates should be removed, and the payments moved to the existing
registrations.

**Decision needed:** do you want a corrective migration/script that reassigns these, or would
you rather re-apply from a clean import once the matcher is fixed? Re-applying is cleaner (the
matcher will do it correctly) but means the already-applied rows have to be un-applied first.

## 6. Decisions to sign off

1. **Year inference for undated items.** Some item names have no year — `(DPS) 10/1`,
   `(DPS) 10/29`, `(BC) 11/10`. Should the year be inferred from the CSV `Purchased` date (same
   year, or the next year if the purchase is late in the year)? That matches how the vendor
   names these sessions.
2. **Cleanup approach.** Corrective migration/script, or un-apply and re-apply after the fix?
3. **Ambiguous-name behaviour.** Confirm that a name matching several sessions with no date
   match should stay unresolved (admin picks) rather than falling back to the latest.

## 7. Files that will change

| File | Change |
| --- | --- |
| `apps/api/src/services/schoolcash.ts` | `parseItemDate` (new), `bestWorkshop` date tie-break, stop auto-accepting ambiguous names |
| `apps/api/src/routes/schoolcash.ts` | `buildItems` passes the parsed date; `allWorkshops` returns `StartDate` (already does) |
| `apps/api/test/schoolcash.test.ts` | Cases for the Handwriting and DPS items against the real export |
| `apps/api/test/schoolcash-sql.test.ts` | Duplicate-upload test uses unambiguous names (a repeated name is no longer auto-resolved) |
| `db/migrations/` | Only if a corrective data migration is chosen |

## 8. Implementation (done)

Decisions taken: the year for an undated item is inferred from the purchase date; an ambiguous name
stays unresolved for an admin to choose; cleanup is a corrective migration (migration 044).

- `parseItemDate(name, purchasedOn)` — reads the trailing `M/D`, `M/D/YY` or `M/D/YYYY` from the
  item name. A missing year comes from the purchase date (same year, or next year when the purchase
  is late in the year). Impossible dates return null.
- `bestWorkshop(name, options, sessionDate)` — a workshop whose `StartDate` matches the session date
  wins over a tie on name score.
- `canAutoResolve(...)` — a name that maps to more than one session is only auto-accepted when the
  date picks exactly one; otherwise it is suggested but left for the admin.
- `buildItems` reads the date from the **raw** item name (normalising strips it) and passes it
  through, using `canAutoResolve`.

Verified: `tsc --noEmit` clean; full API suite 272 passing (new cases for `parseItemDate` and
repeated names); offline check against the real export resolves `Handwriting: The Building
Blocks- 9/15/26` to 2928 (2026-09-15) and `DPS- 1/28/27` to 2995 (2027-01-28).

### Applied data (§5) — done

Migration [`044-schoolcash-fix-wrong-session.sql`](../../db/migrations/044-schoolcash-fix-wrong-session.sql)
moves the rows that were applied before the fix. Applied to test and production; `compare-schema`
reports `NO DRIFT` and `verify-inserts` passes on both.

| Import | Rows | Was on | Now on |
| --- | --- | --- | --- |
| 212 | 959–967 (DPS) | 3005 | 2995 (1/28/27), 2937 (10/1), 2957 (10/29), 2970 (12/10) |
| 375 | 1365–1366 (DPS) | 3005 | 2970 (12/10) |
| 212 | 1022–1023 (Handwriting) | 2992 | 2928 (9/15/26) |
| 212 | 1040–1047 (Sensory) | 3025 | 2967 (2026-12-01) |
| 212 | 958 (BC) | 3023 | 2961 (11/10) |

Two moves landed on a session where the same person already had a registration:

- 767360 (Anna Lee Paschal) duplicated 766998 on 2928 — payment 6724 moved onto 766998, the
  duplicate removed.
- 767325 (Amy Shaw) duplicated 767267 on 2961 — payment 6689 moved onto 767267, the duplicate
  removed.

The items that were resolved to the wrong session were repointed to the session their rows now
belong to (267 → 2995, 526 → 2970, 279 → 2928, 290 → 2967, 266 → 2961).

### Staged imports 354, 375, 416 — done

Re-resolved on test under the new rules: **41** items whose name maps to several sessions and has
no date were cleared back to unresolved (the admin picks), and **11** dated items were moved to
the session the date names (BC → 2961, DPS → 2995, Handwriting → 2928, Pre-K Morning Meeting →
2949). Rows that were already applied were left alone — they are correct.
