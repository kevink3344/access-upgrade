# Turning a Training Request into a Workshop

**From:** A request that arrives through the public Training Request Form and then has to be re-typed by hand
**To:** A "Schedule workshop" action that creates the workshop from the request and links the two
**Prepared:** 2026-11-28
**Status:** **Planning** — nothing here is implemented yet.

**Related:** [Training requests](../features/) · [Form designer](./form-designer.md) ·
[Workshop sessions](./workshop-sessions.md) · [Roadmap](./roadmap.md)

---

## 1. The problem

A school submits a training request through a public link. The request lands on **Training requests**
with the agency, a description of what they want, a contact name, email and phone — plus any extra
questions the form asked.

To actually deliver that training, staff open **Workshops → Add workshop** and re-enter everything:
the agency, a workshop name, a date, a time, a location, a cost. Nothing connects the new workshop
back to the request it came from, so:

- The request never shows as **Scheduled**, even after the workshop has run.
- Staff cannot tell which requests have been handled and which are still waiting.
- The requester's own words (the description, the extra answers) are not visible from the workshop.

---

## 2. What already exists (and why it is not enough)

### 2.1 The "Scheduled workshops" tab

The **Training request drawer** already has a **Scheduled workshops** tab
([TrainingRequestDrawer.tsx](../../apps/web/src/components/TrainingRequestDrawer.tsx)). It is
**read-only**: it lists rows from `core.TrainingRequestScheduled` joined to `core.Workshop`, and says
"Nothing scheduled yet." when empty. There is no way to add a row from the UI.

That tab is the right home for the feature — it already answers "which workshops came from this
request?" — it just has no way to create one.

### 2.2 The link table

```sql
CREATE TABLE core.TrainingRequestScheduled (
    TrainingRequestID INT           NULL REFERENCES core.TrainingRequest(TrainingRequestID),
    WorkshopID        INT           NULL REFERENCES core.Workshop(WorkshopID),
    ScheduledOn       DATETIME2(0)  NULL
);
-- 84 rows / 81 distinct (TrainingRequestID, WorkshopID): 3 duplicates exist.
-- No PK is declared; the ETL must resolve them first.
```

> **That comment is stale.** The loaded table has 84 rows and 84 distinct pairs — no duplicates and
> no NULLs (checked 2026-11-28). See §3.5.

So the relationship is already modelled, and the legacy data already uses it. The **Stage** pill on
the list (`New → Quoted → Scheduled → Invoiced`) is derived from these child rows
([TrainingRequestsPage.tsx](../../apps/web/src/pages/TrainingRequestsPage.tsx)) — which means
creating a link row **automatically** moves the request to "Scheduled". No status column needed.

### 2.3 What is missing

| Piece | State today |
| --- | --- |
| Write endpoint for the link | None |
| Any UI to create the link | None |
| Pre-filling a workshop from a request | None — `WorkshopDrawer` only supports blank-create or edit |
| Unique constraint on the link | None (3 legacy duplicates, no PK) |

---

## 3. Proposed design

### 3.1 The flow

```
Training requests  ──▶  open a request  ──▶  Scheduled workshops tab
                                              │
                                              ├─ [Schedule workshop]   ← new
                                              │
                                              ▼
                                    Add workshop drawer, pre-filled
                                    from the request (agency, name,
                                    description → notes, contact)
                                              │
                                              ▼
                                    POST /api/workshops  → workshopId
                                    POST /api/training-requests/:id/scheduled
                                              │
                                              ▼
                                    Link row inserted → request shows "Scheduled"
```

**One action, two writes.** The workshop is created first, then the link. If the link fails the
workshop still exists (it is a real workshop either way) and the user sees an error telling them to
use "Link an existing workshop" — see §3.4. This is deliberately not a single transaction: a
half-created workshop is recoverable and visible, whereas a rolled-back one would silently discard
everything the user just typed.

### 3.2 Pre-filling the workshop

`WorkshopDrawer` gains an optional `prefill` prop. When present the drawer opens in create mode with
those fields already set; the user can change anything before saving.

| Workshop field | Source | Notes |
| --- | --- | --- |
| `agencyId` | `TrainingRequest.AgencyID` | Direct match |
| `workshopNameId` | *left blank* | The catalog entry is a staff judgement; the request may not map to one |
| `categoryId` | *left blank* | Same — Category is a staff decision |
| `schoolYearId` | current school year | From the same query the dashboard uses |
| `startDate` / `startTime` | *left blank* | The request asks for a date **in free text** (`DatesRequested`, `TimesRequested` on the quote) — not reliably parseable |
| `cost1` | quote `RequestAmt`, if there is exactly one quote | Otherwise blank |
| `notes` | `TrainingRequest.Description` | Trimmed to the column width; the full text stays on the request |
| `workshopCode` | *left blank* | Codes are sequential per workshop name and cannot be guessed |

The drawer shows a small banner at the top: *"Creating from training request #1234 — the requester's
description has been copied to Notes."*

**Why not pre-fill the date.** `DatesRequested` is `NVARCHAR(25)` free text from Access
("Oct, TBD", "3 dates in Jan"). Parsing it would be guessing, and a wrong date on a workshop is worse
than a blank one. The request's requested dates are shown next to the form so staff can copy them.

### 3.3 API

Two endpoints, both `SUPER_ADMIN | ADMIN | MANAGER | EDITOR` (matching the workshop create role).

#### `POST /api/training-requests/:id/scheduled`

```jsonc
// request
{ "workshopId": 3041 }

// 201
{ "trainingRequestId": 1234, "workshopId": 3041, "scheduledOn": "2026-11-28" }

// 404  request or workshop not found
// 409  already linked
```

- Rejects a duplicate link with **409** rather than silently doing nothing, so the UI can say
  "That workshop is already linked to this request."
- `ScheduledOn` is set to `SYSUTCDATETIME()`, matching how the rest of the app records "when".
- Validates both ids exist before inserting, so a crafted `workshopId` cannot create an orphan.

#### `DELETE /api/training-requests/:id/scheduled/:workshopId`

Unlinks. **Does not delete the workshop** — the workshop is real and may have registrations. The
confirmation says so explicitly.

#### `GET /api/training-requests/:id/schedule-defaults`

Returns the pre-fill payload so the web app does not have to join four tables itself:

```jsonc
{
  "agencyId": 2430,
  "agencyName": "Soapstone Preschool",
  "description": "We would like a workshop on …",
  "requestedBy": "Jane Smith",
  "requestEmail": "jane@example.com",
  "requestPhone": "919-555-0100",
  "schoolYearId": 21,
  "cost": 250.00,
  "requestedDates": "3 dates in January",
  "requestedTimes": "1:00–3:00 PM",
  "alreadyScheduled": [3041]
}
```

### 3.4 The tab after the change

**Scheduled workshops** tab gains:

- A **Schedule workshop** primary button (creates a new workshop, pre-filled).
- A **Link an existing workshop** secondary button — opens a searchable picker, for the case where
  the workshop was created first (or the link failed). This also covers the "two writes" gap in §3.1.
- Each linked row gets an **Unlink** action (with the "the workshop itself is kept" confirmation).
- The empty state changes from "Nothing scheduled yet." to the two buttons plus
  *"Nothing scheduled yet — schedule a workshop from this request, or link one that already exists."*

The list's **Stage** pill needs no change: the link row is what makes it say "Scheduled".

### 3.5 Migration — 037-request-scheduled-key.sql

The table has **no primary key**, so a row cannot be addressed for unlinking and the same
(request, workshop) pair could be inserted twice.

**Checked against the dev database (2026-11-28):** 84 rows, **84 distinct pairs, zero duplicates,
zero NULLs**. The "3 duplicates" note in `db/schema.sql` describes the legacy Access data as it was
before the ETL; the loaded table is already clean. That makes this migration simple and safe:

```sql
-- 037-request-scheduled-key.sql
-- core.TrainingRequestScheduled was created without a key: the same
-- (request, workshop) pair could be inserted twice, and no row could be
-- addressed on its own for unlinking.
--
-- The loaded data is already unique (84 rows, 84 distinct pairs, no NULLs),
-- so the pair can be the key directly -- no surrogate id and no filtered
-- index are needed.
ALTER TABLE core.TrainingRequestScheduled
    ALTER COLUMN TrainingRequestID INT NOT NULL;
GO
ALTER TABLE core.TrainingRequestScheduled
    ALTER COLUMN WorkshopID INT NOT NULL;
GO
ALTER TABLE core.TrainingRequestScheduled
    ADD CONSTRAINT PK_TrainingRequestScheduled
        PRIMARY KEY (TrainingRequestID, WorkshopID);
GO
```

The API then addresses a link by its pair — `DELETE /api/training-requests/:id/scheduled/:workshopId`
— and a duplicate insert fails on the primary key, which the route turns into a **409**.

> **Before running:** re-run the duplicate check against whichever database this is applied to. If a
> later import reintroduces duplicate pairs, the `PRIMARY KEY` step fails loudly rather than silently
> dropping history, and the duplicates can be reviewed then.

---

## 4. Files touched

| File | Change |
| --- | --- |
| `db/migrations/037-request-scheduled-key.sql` | **New** — NOT NULL columns + composite primary key |
| `apps/api/src/routes/training-requests.ts` | **New** routes: `POST /:id/scheduled`, `DELETE /:id/scheduled/:workshopId`, `GET /:id/schedule-defaults` |
| `apps/web/src/components/TrainingRequestDrawer.tsx` | Scheduled tab: two buttons, unlink action, new empty state |
| `apps/web/src/components/WorkshopDrawer.tsx` | Optional `prefill` prop; banner when creating from a request |
| `apps/web/src/components/LinkWorkshopPicker.tsx` | **New** — searchable workshop picker for "link an existing" |
| `apps/web/src/api.ts` | Three new client methods |
| `packages/shared/src/index.ts` | `ScheduleDefaults` type; `scheduled` row gains the pair used for unlinking |

No schema changes to `core.Workshop` or `core.TrainingRequest` — the relationship already exists.

---

## 5. Tests

| Test | Where | What it proves |
| --- | --- | --- |
| Link a request to a workshop | `apps/api/test/training-request-scheduled.test.ts` | 201, row present, request detail shows it |
| Link twice → 409 | same | The primary key and the friendly error agree |
| Link a workshop that does not exist → 404 | same | No orphan row |
| Unlink keeps the workshop | same | The workshop still exists after the DELETE |
| Schedule defaults for a request with one quote | same | `cost` comes from `RequestAmt`; agency and description carry over |
| Schedule defaults with two quotes | same | `cost` is null rather than picking one arbitrarily |
| Stage pill flips to "Scheduled" | manual / web | The derived status follows the link |

All read-only except the ones that create and then clean up their own rows, following the existing
suite's convention in `apps/api/test/helpers.ts`.

---

## 6. Rollout

1. **Migration 037** — additive; safe to run before any code is deployed.
2. **API** — the new routes are inert until the UI calls them.
3. **Web** — the Scheduled tab gains its buttons.
4. **Backfill (optional)** — a report listing requests that have a matching workshop by agency +
   date but no link row, so staff can link the ones the legacy data missed.

---

## 7. Decisions I need from you

1. **Where should the action live?** I propose the **Scheduled workshops tab** in the request drawer,
   because that tab already exists and already lists exactly this relationship. The alternative is a
   button on the training requests **list row**, which is faster for bulk work but skips the review
   step. **Recommendation: the tab**, with the list row getting a "New" pill that hints where to go.
2. **Should the workshop name be picked from the catalog, or free-typed?** `core.Workshop` uses
   `WorkshopNameID` (a catalog entry), not free text. A request's description rarely matches a
   catalog name, so pre-filling it would be a guess. **Recommendation: leave it blank** and let staff
   choose; show the description beside the field as a hint.
3. **What happens to extra form answers?** The request may carry answers to custom questions (stored
   in `core.FormAnswer`). **Recommendation:** copy them into the workshop's `Notes` only if Notes is
   empty, as a labelled block — otherwise they stay visible on the request's **Form answers** tab.
4. **Should the request close when the workshop is scheduled?** The list has an Active/Closed filter.
   **Recommendation: no** — a request can produce several workshops, and it should only close when
   staff say so (the existing `IsActive` toggle).

---

## 8. Effort

| Piece | Estimate |
| --- | --- |
| Migration 037 + duplicate check | 0.25 day |
| Three API routes + tests | 1 day |
| `WorkshopDrawer` prefill + banner | 0.5 day |
| Scheduled tab UI + existing-workshop picker | 1 day |
| End-to-end check against the dev slot | 0.5 day |
| **Total** | **~3.25 days** |

---

## 9. What this deliberately does not do

- **Auto-create the workshop** from a request without staff review. A request is a wish, not a
  booking; the date, cost and catalog entry need a person.
- **Parse `DatesRequested` / `TimesRequested`.** Free text from Access; guessing produces wrong dates.
- **Change the Stage pill logic.** It already derives from the link rows and will work unchanged.
- **Touch the public Training Request Form.** The request arrives exactly as it does today.
