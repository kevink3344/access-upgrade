# Evaluations

Post-workshop evaluation surveys: a staff screen for reading historical
results, a public link for collecting new ones after a workshop concludes, and
the folder builder's printed evaluation sheet.

- **Route:** `/evaluations` (staff), `/evaluate/:slug` (public)
- **Nav:** **Data**, directly below **Training requests**
- **Plan:** [`docs/plans/evaluations.md`](../plans/evaluations.md)
- **Migration:** `038-evaluations.sql`

---

## 1. What it shows

Report-centric: pick a school year, optionally narrow by evaluation type and
workshop, and read the results.

| Section | What it answers |
| --- | --- |
| Summary | How many ratings, workshops and free-text answers, and the 1–5 distribution |
| By question | The distribution per question, legacy and new responses pooled |
| Free text | Liked most, liked least, practices, comments, presenter notes |
| Collect | The public link for one workshop, once it has concluded |

**Ratings are shown as a distribution, never a bare average.** Across 3,540
legacy ratings: 5★ = 1,948, 4★ = 1,325, 3★ = 236, 2★ = 21, 1★ = 9. An average
sits near 4.5 and says nothing. The average is displayed only beside the
distribution that qualifies it.

---

## 2. What the data actually contains

| Evaluation type | Workshops (all time) | With evaluations | Ratings |
| --- | --- | --- | --- |
| Teacher | 722 | 105 | 1,986 |
| Standardized | 978 | 58 | 677 |
| Observation | 353 | 44 | 680 |
| Parent | 425 | 24 | 197 |
| Community | 86 | 0 | 0 |
| Parent Module | 13 | 0 | 0 |
| Facilitated Discussion | 1 | 0 | 0 |

**Only 231 of 2,578 workshops (9%) have any evaluation.** Three types have a
question catalog but have never received a response — the type picker labels
them "no responses recorded" rather than hiding them, so an empty result reads
as information rather than a broken screen.

2012–14 holds 80% of all ratings. 2017–18, 2019–20 and 2025–26 are empty.
**2021–22 has zero ratings but 259 free-text comments**, so ratings and
comments are never derived from one another.

---

## 3. How new responses stay comparable

`core.EvaluationResponseAnswer.EvalQuestID` names the legacy question a new
rating mirrors. A 2026 Teacher answer to question 13 lands in the same bucket
as a 2013 one, so the by-question report pools both:

```sql
-- legacy
SELECT q.EvalQuestID, e.WorkshopEvalRating AS Rating FROM core.WorkshopEvalQuestion e ...
UNION ALL
-- new
SELECT q.EvalQuestID, a.Rating FROM core.EvaluationResponseAnswer a ...
```

Without that column a new response could never be compared with history.

New free-text questions with no legacy counterpart appear only in the
free-text tabs — they are new questions, and inventing a historical bucket for
them would misrepresent what they are being compared with.

---

## 4. Collecting responses

1. Open a workshop in the Evaluations screen.
2. **Create evaluation link.** The form is seeded from the workshop's
   evaluation type: one `rating` question per active `core.EvalQuestion`,
   plus a free-text "one thing we could improve".
3. Share `/evaluate/:slug`. Responses are anonymous — no registration is
   created, because an evaluation is not attendance.
4. A repeat submission from the same client is accepted and ignored, so a
   double-tap shows a thank-you rather than an error.

**A workshop must have concluded.** Enforced server-side on both the GET and
the POST, using `COALESCE(EndDate, StartDate)`. A workshop with neither date
set cannot be evaluated.

---

## 5. The folder builder

The printed evaluation sheet now reads `core.EvalQuestion` for the workshop's
evaluation type instead of four hardcoded generic questions. Before this, a
Teacher sheet printed four questions while the database held ten different
ones, so the sheet a participant filled in did not match the questions their
answers were recorded against.

A workshop with no evaluation type, or a type with an empty catalog (Community,
Parent Module), falls back to the generic questions rather than printing a
blank sheet.

---

## 6. API

```
GET  /api/evaluations/types
GET  /api/evaluations/default-year
GET  /api/evaluations/summary?schoolYearId&evalTypeId&workshopId
GET  /api/evaluations/by-question?schoolYearId&evalTypeId&workshopId
GET  /api/evaluations/free-text?kind&schoolYearId&evalTypeId&workshopId
GET  /api/evaluations/workshops?schoolYearId&evalTypeId
GET  /api/evaluations/workshops/:id
GET  /api/evaluations/workshops/:id/link
POST /api/evaluations/workshops/:id/link

GET  /api/public/evaluate/:slug
POST /api/public/evaluate/:slug/submit
```

All staff routes require a session; any signed-in role may read, matching the
Reports hub. The public routes are anonymous and rate-limited.

---

## 7. Relationship to the Reports hub

The Reports hub keeps its five cross-cutting evaluation reports (rating
distribution, summary by workshop, liked most, liked least, practices) with PDF
export and scheduled subscriptions.

`/evaluations` is the per-workshop record: what was asked, what came back, and
the link to collect more. The only shared code is SQL — the two do not share
report definitions, so they cannot drift.
