# Evaluations

Post-workshop evaluation surveys: a staff screen for reading historical
evaluation results, a way to send an evaluation link after a workshop
concludes, and the response capture behind it.

- **Route:** `/evaluations` (staff), `/evaluate/:slug` (public)
- **Status:** built — see [evaluations.md](../features/evaluations.md)
- **Nav:** new top-level item "Evaluations" under **Data**, directly below
  **Training requests**
- **Supersedes:** nothing. The five evaluation reports in the Reports hub stay
  where they are (see §2.2).

---

## 1. What the data looks like today

Verified against both `database/TrainingDatabase.accdb` and the live SQL
database. Row counts match exactly — the ETL ran correctly.

### 1.1 Ratings

| Table | Rows | Purpose |
| --- | --- | --- |
| `core.EvalQuestion` | 33 | Question catalog: 7 eval types × 2 question kinds |
| `core.WorkshopEvalQuestion` | 3,540 | One 1–5 rating per question per workshop |

`core.EvalQuestion.EvaluationTypeID` → `ref.EvalType` (Teacher, Parent,
Observation, Community, Standardized, Parent Module, Facilitated Discussion).
`EvalQuestTypeID` → `ref.EvalQuestionType` (Intention, Satisfaction).

### 1.2 Free text

| Table | Rows | Purpose |
| --- | --- | --- |
| `core.WorkshopLikedMost` | 1,457 | "What did you like most?" |
| `core.WorkshopLikedLeast` | 775 | "What could be improved?" |
| `core.WorkshopPractice` | 1,075 | "What will you change in your practice?" |
| `core.WorkshopComment` | 1,371 | General comments |
| `core.WorkshopPresenterComment` | 119 | Presenter's own notes |
| `core.WorkshopSummaryCount` | 2,929 | Attendance rolled into the eval sheet |

All ten tables join `core.Workshop` → `ref.SchoolYear`, so everything slices by
school year, eval type, and workshop.

### 1.3 Coverage — the constraint that shapes the design

| Eval type | Workshops (all time) | Workshops with evals | Ratings |
| --- | --- | --- | --- |
| Teacher | 722 | 105 | 1,986 |
| Standardized | 978 | 58 | 677 |
| Observation | 353 | 44 | 680 |
| Parent | 425 | 24 | 197 |
| Community | 86 | 0 | 0 |
| Parent Module | 13 | 0 | 0 |
| Facilitated Discussion | 1 | 0 | 0 |

**231 of 2,578 workshops (9%) have any evaluation.** Three eval types have a
question catalog but have never received a response.

By school year:

| Year | Workshops w/ evals | Ratings | Avg |
| --- | --- | --- | --- |
| 2012–13 | 79 | 1,312 | 4.49 |
| 2013–14 | 94 | 1,551 | 4.47 |
| 2014–15 | 6 | 79 | 4.37 |
| 2015–16 | 30 | 356 | 4.39 |
| 2016–17 | 11 | 144 | 4.31 |
| 2017–18 | 0 | 0 | — |
| 2018–19 | 3 | 33 | 4.52 |
| 2019–20 | 0 | 0 | — |
| 2020–21 | 1 | 11 | 4.55 |
| 2021–22 | 0 | 0 | — (but 259 "liked most" comments) |
| 2022–23 | 3 | 30 | 4.60 |
| 2023–24 | 3 | 21 | 4.81 |
| 2024–25 | 1 | 2 | 4.50 |
| 2025–26 | 0 | 0 | — |

2012–14 holds 80% of all ratings. Since 2016–17 an average is computed on one
to three workshops a year. **2021–22 has zero ratings but 259 free-text
comments**, so ratings and comments must not be assumed to move together.

### 1.4 Ratings are skewed, and the scale is 1–5

5★ = 1,948 · 4★ = 1,325 · 3★ = 236 · 2★ = 21 · 1★ = 9.

An average sits near 4.5 and says nothing. Every surface here shows a
**distribution**, matching the decision already recorded in
[reports-hub.md](../features/reports-hub.md) §2.3.

### 1.5 Data quality notes

- `core.EvalQuestion.EvalQuestion` for the Standardized type carries a **leading
  tab** (`\tCourse registration process was easy to use.`). Trim on read.
- `core.WorkshopEvalQuestion.WorkshopEvalRating` is nullable. 3,540 rows, 3,539
  rated — one blank.
- `core.WorkshopEvalQuestion.WorkshopEvalQty` is a **count**, not a rating: it
  is the number of respondents who gave that rating (range 1–62, 720 rows = 1).
  It must not be summed into a rating total without care — see §4.3.
- `core.WorkshopPresenterComment` contains data-entry notes, not only
  feedback (`"No evaluations for this worksop"`). Display as-is; do not
  treat as sentiment.

---

## 2. What already exists (and must not be duplicated)

### 2.1 Folder builder — printed blank sheets

`apps/api/src/services/folder-packet.ts` renders printable evaluation sheets
for the folder builder, cases `eval-teacher` and `eval-parent`.

**These are wrong today.** They print four hardcoded generic questions:

> How well did this workshop meet the stated objectives?
> How useful were the materials and handouts?
> How knowledgeable and prepared was the presenter?
> How likely are you to use what you learned in your classroom?

The database has **ten** real Teacher questions and **four** real Parent
questions, worded differently. The printed sheet and the stored catalog
disagree, so a participant fills in a form whose questions are not the ones
the results are recorded against.

**This plan fixes it** (§5.6) by driving the sheet from `core.EvalQuestion`.

### 2.2 Reports hub — five evaluation reports

`apps/api/src/services/reports.ts` already defines, in group `evaluations`:

| Key | Title |
| --- | --- |
| `evaluation-distribution` | Rating distribution |
| `evaluation-summary` | Summary by workshop |
| `evaluation-liked-most` | Liked most |
| `evaluation-liked-least` | Liked least |
| `evaluation-practices` | Practices adopted |

**These stay.** They are cross-cutting "show me the numbers" reports with PDF
export and scheduled subscriptions. The Evaluations screen is a different
thing: a per-workshop record of what was asked, what came back, and how to
collect more. §4.6 defines the boundary so the two do not drift.

### 2.3 Lookups

`ref.EvalType` and `ref.EvalQuestionType` are already editable through
`/settings/dropdown-lists` (`apps/api/src/routes/lookups.ts` keys `eval-types`
and `eval-question-types`). No new lookup plumbing is needed.

### 2.4 The form designer

`core.FormTemplate` / `FormTemplateVersion` / `FormQuestion` / `FormAnswer`
already implement versioned, paginated, branching forms with a public link
(`core.WorkshopRegistrationLink`) and a public renderer
(`PublicRegisterPage`). `FormTemplate.Kind` is constrained to
`('registration', 'trainingRequest')`.

**This is the machinery to reuse** — an evaluation is a form whose responses
are stored differently and which is tied to a workshop.

---

## 3. Decisions taken

| # | Decision | Consequence |
| --- | --- | --- |
| 1 | **Capture new responses**, not just read history | Needs a migration: a storage kind that is not tied to a registration |
| 2 | **Separate top-level nav item**, not folded into the Reports hub | New route `/evaluations`, new nav entry |
| 3 | **Report-centric first**, workshop tab later | Page opens on year → eval type → results; per-workshop view is a follow-on |
| 4 | **Expose the free-text tables** — comments, presenter notes, summary counts | None of these are visible anywhere today |
| 5 | **Fix the folder builder** to use the real question catalog | Printed sheet and stored results finally agree |

---

## 4. Design

### 4.1 Storage for new responses

The existing `core.FormAnswer` is keyed `RegistrationID INT NOT NULL`, so it
cannot hold an anonymous evaluation response. Two options were considered.

**Chosen: a new table, `core.EvaluationResponse`.**

```sql
CREATE TABLE core.EvaluationResponse (
    EvaluationResponseID BIGINT IDENTITY(1,1) NOT NULL
        CONSTRAINT PK_EvaluationResponse PRIMARY KEY,
    WorkshopID           INT NOT NULL
        CONSTRAINT FK_EvaluationResponse_Workshop REFERENCES core.Workshop(WorkshopID),
    -- Which version of the form the respondent actually saw. Null means the
    -- eval sheet was printed and transcribed, not submitted online.
    FormTemplateVersionID INT NULL
        CONSTRAINT FK_EvaluationResponse_Version
        REFERENCES core.FormTemplateVersion(FormTemplateVersionID),
    -- The link the response came through, for attributing a campaign.
    RegistrationLinkID   INT NULL
        CONSTRAINT FK_EvaluationResponse_Link
        REFERENCES core.WorkshopRegistrationLink(RegistrationLinkID),
    -- Deliberately anonymous: no ParticipantID. Evaluations are collected
    -- without identifying the respondent, and the legacy data never did.
    SubmittedAt          DATETIME2(0) NOT NULL
        CONSTRAINT DF_EvaluationResponse_SubmittedAt DEFAULT SYSUTCDATETIME(),
    -- SHA2_256 of the client IP + the link slug, so the same respondent
    -- cannot submit twice without storing the address itself. Built with the
    -- hashIp() helper already in routes/public.ts, which salts with
    -- JWT_SECRET.
    DedupeHash           CHAR(64) NULL
);
CREATE INDEX IX_EvaluationResponse_Workshop ON core.EvaluationResponse(WorkshopID);
CREATE INDEX IX_EvaluationResponse_Dedupe ON core.EvaluationResponse(RegistrationLinkID, DedupeHash)
    WHERE DedupeHash IS NOT NULL;
```

```sql
CREATE TABLE core.EvaluationResponseAnswer (
    EvaluationResponseAnswerID BIGINT IDENTITY(1,1) NOT NULL
        CONSTRAINT PK_EvaluationResponseAnswer PRIMARY KEY,
    EvaluationResponseID BIGINT NOT NULL
        CONSTRAINT FK_ERA_Response REFERENCES core.EvaluationResponse(EvaluationResponseID),
    -- Exactly one of these is set: a rating answer names the legacy question
    -- it corresponds to; a free-text answer names the form question.
    EvalQuestID          INT NULL
        CONSTRAINT FK_ERA_Question REFERENCES core.EvalQuestion(EvalQuestID),
    FormQuestionID       INT NULL
        CONSTRAINT FK_ERA_FormQuestion REFERENCES core.FormQuestion(FormQuestionID),
    Rating               TINYINT NULL,
    AnswerText           NVARCHAR(MAX) NULL,
    CONSTRAINT CK_ERA_Target CHECK (EvalQuestID IS NOT NULL OR FormQuestionID IS NOT NULL),
    CONSTRAINT CK_ERA_Rating CHECK (Rating IS NULL OR Rating BETWEEN 1 AND 5)
);
CREATE INDEX IX_ERA_Response ON core.EvaluationResponseAnswer(EvaluationResponseID);
```

**Why not reuse `FormAnswer`.** Relaxing `RegistrationID` to nullable would
put anonymous rows in a table every registration export reads, and every
existing query would need a `RegistrationID IS NOT NULL` guard to stay
correct. A separate table is cheaper to reason about and cannot break the
registration path.

**Why `EvalQuestID` on the answer.** It is what makes new responses
comparable with the 3,540 legacy ones: a new Teacher response to question 13
lands in the same analytical bucket as a 2013 one. Without it, history and
new data could never be combined.

### 4.2 A new form kind

`core.FormTemplate.Kind` gains a third value, `evaluation`:

```sql
ALTER TABLE core.FormTemplate DROP CONSTRAINT CK_FormTemplate_Kind;
ALTER TABLE core.FormTemplate ADD CONSTRAINT CK_FormTemplate_Kind
    CHECK (Kind IN ('registration', 'trainingRequest', 'evaluation'));
```

`FormTemplateKind` in `apps/api/src/services/forms.ts` gains `'evaluation'`,
and `FORM_KINDS` gains it. `getKindForLink` already reads `Kind`, so it
returns the new value with no change.

**An evaluation form must be tied to a workshop.** Unlike a training request,
which is standalone, an evaluation is *about* a workshop and its questions
depend on that workshop's `EvalTypeID`. The link therefore always carries a
`WorkshopID`; `FormTemplateID` on the link is set as well, which the existing
`CK_RegistrationLink_Target` allows.

### 4.3 Question types

The existing `FieldType` set has no rating control. Two additions:

| New type | Renders | Stores |
| --- | --- | --- |
| `rating` | Five radio buttons labelled 1–5 with the scale legend | `Rating` |
| `scale` | Same, but with a per-question legend from `OptionsJson` | `Rating` |

Both need `CK_FormQuestion_FieldType` widened. `longtext` already covers the
free-text questions, so Liked Most / Liked Least / Comments need no new type.

**Seeding a workshop's evaluation form.** When staff create an evaluation for
a workshop, the questions are pre-filled from `core.EvalQuestion` where
`EvaluationTypeID = workshop.EvalTypeID AND IsActive = 1`, ordered by
`EvalQuestNum`, each as a `rating` question with `mapsToColumn` left null and
a new column `EvalQuestID` on `core.FormQuestion` recording the legacy
question it mirrors:

```sql
ALTER TABLE core.FormQuestion ADD EvalQuestID INT NULL
    CONSTRAINT FK_FormQuestion_EvalQuestion REFERENCES core.EvalQuestion(EvalQuestID);
```

Staff can then edit, reorder, or add free-text questions before publishing.
The seed is a starting point, not a constraint — a workshop can be evaluated
on different questions than the catalog suggests.

### 4.4 The staff screen — `/evaluations`

Report-centric, as decided. Three panes:

```
┌ School year ──────────┬ Eval type ────────┬ Workshop ───────────────┐
│ 2023–24  ▾            │ All types    ▾    │ All workshops        ▾  │
└───────────────────────┴───────────────────┴─────────────────────────┘

┌ Summary ────────────────────────────────────────────────────────────┐
│ 21 responses · 3 workshops · avg 4.81  ▁▂▃▅█  (rating distribution) │
└─────────────────────────────────────────────────────────────────────┘

┌ By question ────────────────────────────────────────────────────────┐
│ Question                          Resp  1★ 2★ 3★ 4★ 5★   Avg       │
│ The goals/objectives were made…     198  4  9 21 64 100  4.50       │
│ …                                                                   │
└─────────────────────────────────────────────────────────────────────┘

┌ Free text ──────────────────────────────────────────────────────────┐
│ [Liked most] [Liked least] [Practices] [Comments] [Presenter notes] │
│ 2024-03-12 · Teacher · Classroom Management                         │
│ "I am not alone in what I am going through…"                        │
└─────────────────────────────────────────────────────────────────────┘
```

Behaviours:

- **Year defaults to the newest year with data**, reusing the existing
  `latestSchoolYear` probe pattern from `reports.ts` rather than opening on an
  empty 2026–27.
- **Eval types with no responses are still selectable**, and the result says so
  explicitly: *"Community evaluations have never received a response."* This is
  the §1.3 finding surfaced rather than hidden.
- **Years with no data are shown as gaps**, not omitted, so a trend is honest.
- **Rating distribution, never a lone average** (§1.4). An average is displayed
  only alongside the distribution that qualifies it.
- **Free-text tabs** expose the four tables plus presenter notes — the
  decision-4 items that are invisible today.
- **Summary counts** (`WorkshopSummaryCount`) appear as a small attendance
  block on the workshop detail, because that is what they describe.

### 4.5 The workshop tab — deferred, but designed for

Decision 3 asks for report-centric now and a workshop tab later. The screen is
built so that adding it is a fourth filter, not a rewrite:

- All queries already take an optional `WorkshopID`.
- `/evaluations?workshopId=123` renders the same page filtered to one workshop.
- A workshop drawer gains an **Evaluations** tab later that links there.

Nothing in §4.4 assumes the workshop filter is absent.

### 4.6 Boundary with the Reports hub

To stop the two drifting:

- The Reports hub keeps the five cross-cutting reports, with PDF and
  subscriptions.
- `/evaluations` is the per-workshop record: what was asked, what came back,
  and the link to collect more.
- **The only shared code is SQL.** Both read `core.WorkshopEvalQuestion`; the
  Evaluations screen does not re-implement the report definitions, and the
  reports do not link into the screen.
- If a question arises in both places, it belongs in the Reports hub.

### 4.7 Collecting responses — `/evaluate/:slug`

A public page, sibling to `/register/:slug`, reusing `PublicRegisterPage`'s
form renderer and the same anonymous rate limiting already in
`routes/public.ts`.

Flow:

1. Staff open a workshop → **Evaluations** → **Create evaluation link**.
2. The link is a `core.WorkshopRegistrationLink` row with `WorkshopID` set,
   `FormTemplateID` set, `IsActive` off until published.
3. The public page loads the pinned version, renders `rating` and free-text
   questions, and posts to `/api/public/evaluate/:slug/submit`.
4. The server writes one `core.EvaluationResponse` and one
   `core.EvaluationResponseAnswer` per answered question, deriving
   `EvalQuestID` from `core.FormQuestion.EvalQuestID`.
5. **No registration is created.** An evaluation is not attendance.
6. A respondent may submit once per link (`DedupeHash`); a repeat submission
   shows a thank-you rather than an error.

**Workshop must have concluded.** The link refuses to open before
`COALESCE(core.Workshop.EndDate, core.Workshop.StartDate)` — this is the
"after it has concluded" requirement, enforced server-side, not just hidden in
the UI. Both columns are nullable, and `CK_Workshop_Dates` already guarantees
`EndDate >= StartDate` when both are present, so the fallback is safe. A
workshop with neither date set cannot be evaluated and says so.

### 4.8 Reading new and old together

Because new answers carry `EvalQuestID`, the by-question report unions both:

```sql
-- legacy rows
SELECT q.EvalQuestID, q.EvalQuestion, e.WorkshopEvalRating AS Rating
  FROM core.WorkshopEvalQuestion e
  JOIN core.EvalQuestion q ON q.EvalQuestID = e.EvalQuestID
 WHERE e.WorkshopEvalRating IS NOT NULL
UNION ALL
-- new rows
SELECT q.EvalQuestID, q.EvalQuestion, a.Rating
  FROM core.EvaluationResponseAnswer a
  JOIN core.EvaluationResponse r ON r.EvaluationResponseID = a.EvaluationResponseID
  JOIN core.EvalQuestion q ON q.EvalQuestID = a.EvalQuestID
 WHERE a.Rating IS NOT NULL
```

Free-text answers with no legacy counterpart (`EvalQuestID` null) appear only
in the free-text tabs, which is correct — they are new questions.

---

## 5. Work breakdown

Each step is independently reviewable and independently deployable.

### 5.1 Migration `038-evaluations.sql`

- `core.EvaluationResponse`, `core.EvaluationResponseAnswer` (§4.1)
- `core.FormTemplate.Kind` gains `'evaluation'` (§4.2)
- `core.FormQuestion.EvalQuestID` (§4.3)
- `CK_FormQuestion_FieldType` widened for `rating` / `scale`
- Mirrored into `db/schema.sql` per the migrations README rule 3
- Applied to **test then production**, then `compare-schema.ps1` must report
  `NO DRIFT` and `verify-inserts.ps1` must pass — both, in the same change

**Verified.** The statements below were dry-run against the test database
inside a transaction and rolled back: they apply cleanly and leave nothing
behind. Constraint names `CK_FormTemplate_Kind` and `CK_FormQuestion_FieldType`
were confirmed to exist first, so the `DROP` statements will not fail.

```sql
-- =====================================================================
--  038 — Evaluation surveys
-- =====================================================================
--  See docs/plans/evaluations.md
--  Idempotent: safe to run twice.
-- =====================================================================

SET NOCOUNT ON;
GO

IF OBJECT_ID('core.EvaluationResponse', 'U') IS NULL
BEGIN
    CREATE TABLE core.EvaluationResponse (
        EvaluationResponseID  BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_EvaluationResponse PRIMARY KEY,
        WorkshopID            INT NOT NULL
            CONSTRAINT FK_EvaluationResponse_Workshop
            REFERENCES core.Workshop(WorkshopID),
        FormTemplateVersionID INT NULL
            CONSTRAINT FK_EvaluationResponse_Version
            REFERENCES core.FormTemplateVersion(FormTemplateVersionID),
        RegistrationLinkID    INT NULL
            CONSTRAINT FK_EvaluationResponse_Link
            REFERENCES core.WorkshopRegistrationLink(RegistrationLinkID),
        SubmittedAt           DATETIME2(0) NOT NULL
            CONSTRAINT DF_EvaluationResponse_SubmittedAt DEFAULT SYSUTCDATETIME(),
        DedupeHash            CHAR(64) NULL
    );
    CREATE INDEX IX_EvaluationResponse_Workshop
        ON core.EvaluationResponse(WorkshopID);
    CREATE INDEX IX_EvaluationResponse_Dedupe
        ON core.EvaluationResponse(RegistrationLinkID, DedupeHash)
        WHERE DedupeHash IS NOT NULL;
    PRINT 'core.EvaluationResponse created';
END
ELSE PRINT 'core.EvaluationResponse already exists';
GO

IF OBJECT_ID('core.EvaluationResponseAnswer', 'U') IS NULL
BEGIN
    CREATE TABLE core.EvaluationResponseAnswer (
        EvaluationResponseAnswerID BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_EvaluationResponseAnswer PRIMARY KEY,
        EvaluationResponseID       BIGINT NOT NULL
            CONSTRAINT FK_ERA_Response
            REFERENCES core.EvaluationResponse(EvaluationResponseID),
        EvalQuestID                INT NULL
            CONSTRAINT FK_ERA_Question
            REFERENCES core.EvalQuestion(EvalQuestID),
        FormQuestionID             INT NULL
            CONSTRAINT FK_ERA_FormQuestion
            REFERENCES core.FormQuestion(FormQuestionID),
        Rating                     TINYINT NULL,
        AnswerText                 NVARCHAR(MAX) NULL,
        CONSTRAINT CK_ERA_Target
            CHECK (EvalQuestID IS NOT NULL OR FormQuestionID IS NOT NULL),
        CONSTRAINT CK_ERA_Rating
            CHECK (Rating IS NULL OR Rating BETWEEN 1 AND 5)
    );
    CREATE INDEX IX_ERA_Response
        ON core.EvaluationResponseAnswer(EvaluationResponseID);
    PRINT 'core.EvaluationResponseAnswer created';
END
ELSE PRINT 'core.EvaluationResponseAnswer already exists';
GO

IF COL_LENGTH('core.FormQuestion', 'EvalQuestID') IS NULL
BEGIN
    ALTER TABLE core.FormQuestion ADD EvalQuestID INT NULL
        CONSTRAINT FK_FormQuestion_EvalQuestion
        REFERENCES core.EvalQuestion(EvalQuestID);
    PRINT 'added core.FormQuestion.EvalQuestID';
END
ELSE PRINT 'core.FormQuestion.EvalQuestID already exists';
GO

-- Widen the form-kind vocabulary with 'evaluation'.
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormTemplate_Kind')
BEGIN
    ALTER TABLE core.FormTemplate DROP CONSTRAINT CK_FormTemplate_Kind;
    PRINT 'dropped CK_FormTemplate_Kind';
END
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormTemplate_Kind')
BEGIN
    ALTER TABLE core.FormTemplate ADD CONSTRAINT CK_FormTemplate_Kind
        CHECK (Kind IN ('registration', 'trainingRequest', 'evaluation'));
    PRINT 'added CK_FormTemplate_Kind with evaluation';
END
GO

-- Widen the field-type vocabulary with 'rating' and 'scale'.
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormQuestion_FieldType')
BEGIN
    ALTER TABLE core.FormQuestion DROP CONSTRAINT CK_FormQuestion_FieldType;
    PRINT 'dropped CK_FormQuestion_FieldType';
END
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormQuestion_FieldType')
BEGIN
    ALTER TABLE core.FormQuestion ADD CONSTRAINT CK_FormQuestion_FieldType
        CHECK (FieldType IN ('text', 'longtext', 'number', 'select', 'radio',
                             'checkbox', 'agency', 'session', 'rating', 'scale'));
    PRINT 'added CK_FormQuestion_FieldType with rating/scale';
END
GO
```

### 5.2 Service layer — `apps/api/src/services/evaluations.ts`

- `listEvalTypesWithData(schoolYearId)` — the §1.3 table, so the UI can say
  which types are empty
- `summary(schoolYearId, evalTypeId?, workshopId?)` — response count,
  distribution, average
- `byQuestion(...)` — the union in §4.8
- `freeText(kind, ...)` — one function over the five tables, parameterised by
  table and column, the same shape as `freeTextReport` in `reports.ts`
- `latestYearWithEvaluations()` — the default year
- `seedQuestionsForWorkshop(workshopId)` — §4.3

### 5.3 API routes — `apps/api/src/routes/evaluations.ts`

```
GET  /api/evaluations/summary?schoolYearId&evalTypeId&workshopId
GET  /api/evaluations/by-question?schoolYearId&evalTypeId&workshopId
GET  /api/evaluations/free-text?kind&schoolYearId&evalTypeId&workshopId
GET  /api/evaluations/types?schoolYearId
POST /api/workshops/:id/evaluation-link      # create / re-activate
GET  /api/workshops/:id/evaluation-link      # current link + response count
```

Mounted in `server.ts` beside the other `/api` routers. Authenticated; any
signed-in role may read, matching the Reports hub.

### 5.4 Public capture — `routes/public.ts` + `services/forms.ts`

- `GET  /api/public/evaluate/:slug` — the form, the workshop, and whether the
  workshop has concluded
- `POST /api/public/evaluate/:slug/submit`
- `getKindForLink` already returns `'evaluation'`; the submit branch in
  `public.ts` gains a third case beside `registration` and `trainingRequest`
- Reuses the existing in-memory `rateLimit()` helper and `hashIp()` in
  `routes/public.ts` — no new limiter

### 5.5 Web — `/evaluations` page

- `apps/web/src/pages/EvaluationsPage.tsx` (§4.4)
- `apps/web/src/pages/PublicEvaluatePage.tsx` (§4.7)
- Route in `main.tsx`: `/evaluations` for staff, `/evaluate/:slug` in the
  public block **before** the auth check, exactly as `/register/:slug` is
- Nav entry in `AppShell.tsx`, group **Data**, directly after
  **Training requests**
- Page title in the `main.tsx` path→title map
- `apps/web/src/styles/ui-evaluations.css`, following the existing
  `ui-reports.css` conventions

### 5.6 Folder builder fix — `services/folder-packet.ts`

Replace the hardcoded question arrays in `evaluationSheet()` with a read of
`core.EvalQuestion` for the workshop's `EvalTypeID`:

- Questions ordered by `EvalQuestNum`, `IsActive = 1`
- Leading tabs trimmed (§1.5)
- The 1–5 scale legend kept as-is
- The free-text "one thing we could improve" line kept, because the legacy
  sheet had a free-text box and the catalog has no equivalent question
- **Fallback:** a workshop with no `EvalTypeID`, or an eval type with no
  questions, prints the current four generic questions rather than an empty
  sheet. This keeps the folder builder working for the 86 Community and 13
  Parent Module workshops.

This is the decision-5 item and is independent of the rest — it can ship first.

---

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| New responses and legacy responses are not comparable | `EvalQuestID` on both sides (§4.8); free-text-only new questions are flagged |
| `WorkshopEvalQty` is a count, not a rating | Never summed as a rating; shown only as "respondents who gave this rating" |
| Evaluation links sent before a workshop runs | Server-side `EndDate` check (§4.7), not a UI-only guard |
| The folder builder breaks for workshops with no eval type | Explicit fallback to the current generic sheet (§5.6) |
| Anonymous submissions used to spam | Existing rate limiter plus `DedupeHash` per link |
| Reports hub and Evaluations screen drift | §4.6 boundary: shared SQL only, no shared definitions |
| Migration reaches test but not production | Migrations README rule 2 — apply to both in the same change, then `compare-schema.ps1` |

---

## 7. Out of scope

- Per-workshop **tab** in the workshop drawer — designed for (§4.5), not built
- PDF export of the Evaluations screen — the Reports hub already exports these
- Scheduled evaluation summary emails — `core.ReportSubscription` covers the
  hub reports; not extended here
- Migrating the 3,540 legacy ratings into `EvaluationResponse` — they stay in
  `WorkshopEvalQuestion`, which is their correct home
- Sentiment analysis of free text — the data includes data-entry notes (§1.5)
  that would be misread

---

## 8. Acceptance criteria

- **Evaluations** appears in the nav under Data, directly below Training
  requests, and opens on the newest school year that has data.
- The screen shows a rating **distribution**, not a bare average.
- Eval types with no responses are selectable and say so.
- Free-text tabs expose Liked most, Liked least, Practices, Comments, and
  Presenter notes.
- A workshop that has concluded can be given an evaluation link; one that has
  not cannot, even by calling the API directly.
- A submitted evaluation writes one response and does not create a
  registration.
- New and legacy ratings appear together in the by-question report.
- The folder builder prints the workshop's real questions, and still prints a
  usable sheet for a workshop with no eval type.
- `compare-schema.ps1` reports `NO DRIFT` and `verify-inserts.ps1` passes on
  both test and production.
