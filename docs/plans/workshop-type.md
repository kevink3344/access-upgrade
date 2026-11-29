# Workshop Type — In person, Virtual, Off-site

**From:** No way to say how a workshop is delivered
**To:** An optional **Workshop type** field beside Category, with a colour-coded badge on the calendar
**Prepared:** 2026-11-29
**Status:** **Planning** — nothing here is implemented yet.

**Related:** [Request to workshop](./request-to-workshop.md) · [Workshop sessions](./workshop-sessions.md) ·
[Schema notes](./2026-11-19-schema.md) · [Roadmap](./roadmap.md)

---

## 1. The ask

Staff want a **Workshop type** on a workshop: **In person**, **Virtual**, or **Off-site**. Optional.
It should sit next to the **Category** field on the Add/Edit workshop screen.

The same request appears in [11.28.26-updates.md](./11.28.26-updates.md) as
*"In Person Workshops should be RED, Vertual GREEN, and Offsite PURPLE"* — so the field is also
meant to drive a colour on the calendar.

---

## 2. The trap: two legacy columns that look like this field

`core.Workshop` already has `TorP` and `VorIP`:

```sql
TorP   INT NULL,
VorIP  INT NULL,   -- legacy VorIP
```

They look like they might already hold this. **They do not, and they must not be reused.**

| Evidence | Detail |
| --- | --- |
| Values | `VorIP` ∈ {NULL, 0, 1, 2}; `TorP` ∈ {NULL, 1, 2}. 2,600 workshops. |
| The migration plan | [access-migration.md](./access-migration.md) §B.1 assumed `tblWorkshops.Virtual` / `In-Person` were *booleans*: "Convert to `BIT`; confirm no values other than 0/1". |
| What was actually found | [2026-11-19-schema.md](./2026-11-19-schema.md): **"12 and 17 distinct values, range 0–14"** — the assumption was wrong, and converting "would have destroyed data". |
| What survived | Only the small remaining range (0–2), because the ETL cast to `INT`. |
| Nothing reads it | No code in `apps/` references `VorIP` or `TorP`. |

The values also do not line up with delivery mode. Cross-tabulating `VorIP` against the workshop's
agency:

- `VorIP = 1` covers both `Project Enlightenment` (88) and `"Pam's School of Raleigh"` (1) — an
  on-site and an off-site workshop, same code.
- `VorIP = 0` covers `null` agency (15) *and* named schools.
- `TorP` is NULL for 1,628 workshops and 1 or 2 for the rest, with no pattern that matches the three
  types.

**Conclusion:** these are legacy artefacts of unknown meaning. Reusing them would put wrong values
on 2,600 historical workshops and make the new field untrustworthy from day one.

> **Recommendation: add a new column.** Leave `TorP`/`VorIP` untouched and undocumented in the UI.
> If someone later works out what they meant, that is a separate, evidence-led job.

---

## 3. Design

### 3.1 Storage — migration 037-workshop-delivery-type.sql

A nullable `NVARCHAR(10)` with a `CHECK` constraint, matching how `FormTemplate.Kind` is done in
this schema (a small fixed vocabulary, constrained in the database rather than a lookup table):

```sql
-- 037-workshop-delivery-type.sql
-- How a workshop is delivered. Optional: the 2,600 migrated workshops have no
-- value, and staff are not forced to pick one.
--
-- Stored as text, not a lookup table, because the vocabulary is fixed and
-- small (three values) and the constraint documents it in one place -- the
-- same approach as core.FormTemplate.Kind.
--
-- Deliberately NOT reusing TorP/VorIP: the migration plan assumed those were
-- booleans, they turned out to hold 12 and 17 distinct values, and nothing
-- has ever established what they mean. See docs/plans/workshop-type.md §2.
IF COL_LENGTH('core.Workshop', 'DeliveryType') IS NULL
BEGIN
    ALTER TABLE core.Workshop
        ADD DeliveryType NVARCHAR(10) NULL;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
                WHERE name = 'CK_Workshop_DeliveryType'
                  AND parent_object_id = OBJECT_ID('core.Workshop'))
BEGIN
    ALTER TABLE core.Workshop
        ADD CONSTRAINT CK_Workshop_DeliveryType
        CHECK (DeliveryType IS NULL OR DeliveryType IN ('inPerson', 'virtual', 'offSite'));
END
GO
```

**Why the name `DeliveryType`, not `WorkshopType`.** `ref.EvalType` is already exposed through the
API as `evalTypeId` and its UI label is *"Evaluation type"*, but the legacy column is literally named
`WorkshopType`. Adding a second thing called "workshop type" guarantees confusion. `DeliveryType`
says exactly what it is, and the UI label is still **"Workshop type"** as staff asked.

**Why camelCase in the database.** The values are a contract with the API and the web app, not
display text. Storing `inPerson` means the UI never has to map `'In Person'` → `'in-person'` →
`'inPerson'`; the label and the colour live in one place in the web app (§3.4).

### 3.2 API

`apps/api/src/routes/workshops.ts`:

| Change | Detail |
| --- | --- |
| `workshopWriteSchema` | `deliveryType: z.enum(['inPerson', 'virtual', 'offSite']).nullable().optional()` |
| `COLUMN_MAP` | `deliveryType: 'DeliveryType'` |
| `paramType()` | Needs a `DeliveryType` branch returning `sql.NVarChar(10)`. The existing fallback returns `NVarChar(255)` for anything unrecognised, which the CHECK constraint would reject at the database rather than the API — add the branch so the error surfaces as a 422 instead. |
| `GET /api/workshops` (list) | Return `deliveryType` in each row |
| `GET /api/workshops/:id` | Returned by `SELECT w.*`, so no change — but confirm the row type includes it || `GET /api/workshops/calendar` | Return `deliveryType` so the calendar can colour chips |
| OpenAPI block | Add `deliveryType` to the documented schema |

No new endpoint. The existing create/patch routes handle it once the column map and schema know
about it.

### 3.3 The form — beside Category

The current Details fieldset ends with a full-width Category:

```
[ Workshop name                                    ]
[ Code              ] [ School year               ]
[ Category                                        ]   ← full width today
```

Category becomes a half-width field in a `field-row`, with **Workshop type** beside it:

```
[ Workshop name                                    ]
[ Code              ] [ School year               ]
[ Category          ] [ Workshop type             ]
```

`Workshop type` is a `<select>` with four options — `— none —`, `In person`, `Virtual`, `Off-site` —
defaulting to `— none —`, since the field is optional. It reuses the existing `.field` / `select`
styling, so no new CSS.

The drawer's `form` state gains `deliveryType`, seeded from `existing.DeliveryType ?? ''` and sent
only when set, matching how `categoryId` already works.

### 3.4 Display

| Where | What |
| --- | --- |
| **Workshop drawer** | The field itself (above) |
| **Workshops list** | A small badge after the workshop name, next to the code — `In person` / `Virtual` / `Off-site`. Nothing renders when the value is null. |
| **Calendar chips** | The colour from the staff note: **In person = red**, **Virtual = green**, **Off-site = purple** |

**A note on the calendar colours.** Today a chip's background is the *capacity* tone (open / nearly
full / full / cancelled), which is the more urgent signal — a full workshop matters more than where
it is. Putting delivery colour in the background would hide that.

**Recommendation:** keep the capacity background and add a **left border stripe** in the delivery
colour, plus the type in the chip's tooltip. That satisfies "In Person should be RED" without losing
the capacity signal. If staff would rather have the whole chip coloured by type, that is a one-line
change — see §7.

The colours go in `ui-calendar.css` as CSS custom properties so they can be tuned without touching
markup:

```css
.cal-chip.delivery-inPerson { border-left: 3px solid var(--delivery-in-person); }
.cal-chip.delivery-virtual  { border-left: 3px solid var(--delivery-virtual); }
.cal-chip.delivery-offSite  { border-left: 3px solid var(--delivery-off-site); }
```

### 3.5 Filtering (optional, recommended)

The Workshops list already has Status and School-year filters. A **Workshop type** filter is cheap
once the column exists — the list route filters on `w.DeliveryType = @dt` the same way it filters on
`SchoolYearID`. **Recommendation: include it**, because "show me the virtual workshops" is the
obvious next question once staff can tag them.

---

## 4. Files touched

| File | Change |
| --- | --- |
| `db/migrations/037-workshop-delivery-type.sql` | **New** — column + CHECK constraint |
| `apps/api/src/routes/workshops.ts` | Schema, column map, param type, list + calendar output, optional filter |
| `apps/web/src/components/WorkshopDrawer.tsx` | Category into a `field-row`; new Workshop type select; seed from the record |
| `apps/web/src/pages/WorkshopsPage.tsx` | Badge in the name cell; optional filter control |
| `apps/web/src/components/WorkshopCalendar.tsx` | Delivery class on the chip; type in the tooltip |
| `apps/web/src/styles/ui-calendar.css` | Three stripe colours |
| `packages/shared/src/index.ts` | `WorkshopDeliveryType` union; `deliveryType` on the calendar entry and list row types |

No change to `core.TrainingRequest` or the request-to-workshop flow — though when that feature is
built, the pre-fill could default the type from the request's `Location` (see §7).

---

## 5. Tests

| Test | Where | What it proves |
| --- | --- | --- |
| Create with each of the three values | `apps/api/test/workshop-delivery-type.test.ts` (**new** — there is no workshops test file today) | Round-trips through create → get |
| Create with `deliveryType: null` | same | Optional really is optional |
| Create with `'in person'` → 422 | same | The enum rejects free text, so the CHECK never fires in normal use |
| Patch only `deliveryType` | same | Partial update leaves the other columns alone |
| Calendar returns `deliveryType` | same | The chip has something to colour |
| Existing workshop with no type | same | Reads back as `null`, not `''` |

---

## 6. Rollout

1. **Migration 037** — additive and nullable; safe to run before the code ships. All 2,600 existing
   workshops get `NULL`, which the UI renders as nothing.
2. **API** — accepts and returns the field; nothing breaks if the web app is still old.
3. **Web** — the field, the badge and the calendar stripe appear.
4. **Backfill (optional, later)** — a report of workshops whose agency is
   *"Project Enlightenment Virtual Workshop"* (AgencyID 2430) so staff can set those to **Virtual**
   in bulk. **Do not automate this** — the agency is a hint, not a rule, and only staff can confirm.

---

## 7. Decisions I need from you

1. **Calendar colour: stripe or whole chip?** I recommend a **left stripe** so the capacity colour
   (open / nearly full / full) is not lost. The staff note says the workshops "should be RED / GREEN /
   PURPLE" — if that means the whole chip, say so and it is a one-line change, but full workshops
   would then stop standing out.
2. **Should it be filterable?** Recommend yes — a Workshop type filter on the Workshops list.
3. **Should it show anywhere else?** Candidates: the public registration page (a family would like to
   know it is virtual), the folder packet, and the certificate. I have left all three out of scope
   until you say.
4. **Should the request-to-workshop pre-fill set it?** When that feature is built, a request whose
   agency is the Virtual Workshop agency could default to **Virtual**. Recommend **no default** —
   same reasoning as the backfill.

---

## 8. Effort

| Piece | Estimate |
| --- | --- |
| Migration + API (schema, map, list, calendar, filter) | 0.5 day |
| Drawer field + list badge | 0.5 day |
| Calendar stripe + tooltip | 0.25 day |
| Tests | 0.25 day |
| **Total** | **~1.5 days** |

---

## 9. What this deliberately does not do

- **Reuse `TorP`/`VorIP`** — see §2. They stay untouched.
- **Backfill the 2,600 historical workshops** — the data does not support a reliable rule.
- **Make the field required** — staff asked for optional, and most of the history has no value.
- **Rename `ref.EvalType`** — its "Evaluation type" label is confusing next to "Workshop type", but
  renaming it is a separate change with its own blast radius.
