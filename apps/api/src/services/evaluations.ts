import { query, sql, type SqlParam } from '../db.js';
import type {
  EvaluationFreeTextKind,
  EvaluationFreeTextRow,
  EvaluationQuestionRow,
  EvaluationSummary,
  EvaluationTypeSummary,
  EvaluationWorkshopOption,
} from '@pe/shared';

/**
 * Post-workshop evaluation surveys.
 *
 * Two sources feed every read here:
 *
 *   - the legacy tables migrated from Access (`core.WorkshopEvalQuestion` and
 *     the five free-text tables), which hold 3,540 ratings from 2012–2025;
 *   - `core.EvaluationResponse` / `core.EvaluationResponseAnswer`, which hold
 *     responses collected through a public evaluation link.
 *
 * New rating answers carry `EvalQuestID` — the legacy question they mirror —
 * so the two can be pooled in one distribution. Without that column a 2026
 * Teacher answer could never be compared with a 2013 one.
 *
 * See docs/plans/evaluations.md.
 */

export interface EvaluationFilter {
  schoolYearId?: number | null;
  evalTypeId?: number | null;
  workshopId?: number | null;
}

function bind(entries: [string, SqlParam][]): Record<string, SqlParam> {
  return Object.fromEntries(entries);
}

function p(name: string, value: SqlParam['value'], type: SqlParam['type']): [string, SqlParam] {
  return [name, { type, value }];
}

/**
 * The WHERE fragment shared by every read, and the parameters it needs.
 *
 * `w` must be `core.Workshop` in the caller's FROM clause. Every filter is
 * optional: an unfiltered call spans all years and types, which is what the
 * headline summary wants.
 */
function whereClause(filter: EvaluationFilter): { sql: string; params: Record<string, SqlParam> } {
  const parts: string[] = [];
  const entries: [string, SqlParam][] = [];

  if (filter.schoolYearId != null) {
    parts.push('w.SchoolYearID = @sy');
    entries.push(p('sy', filter.schoolYearId, sql.Int));
  }
  if (filter.evalTypeId != null) {
    parts.push('w.EvalTypeID = @et');
    entries.push(p('et', filter.evalTypeId, sql.Int));
  }
  if (filter.workshopId != null) {
    parts.push('w.WorkshopID = @ws');
    entries.push(p('ws', filter.workshopId, sql.Int));
  }

  return {
    sql: parts.length ? `AND ${parts.join(' AND ')}` : '',
    params: bind(entries),
  };
}

/**
 * Every evaluation type, with the workshops and responses it actually has.
 *
 * Counted across all time, not the selected year: the point of this call is
 * to tell the screen which types have ever had data, so an empty type can be
 * labelled rather than silently returning nothing.
 */
export async function listTypes(): Promise<EvaluationTypeSummary[]> {
  const r = await query<{
    EvalTypeID: number;
    WorkshopType: string;
    Workshops: number;
    Responses: number;
  }>(
    `SELECT et.EvalTypeID,
            et.WorkshopType,
            COUNT(DISTINCT CASE WHEN e.WorkshopEvaluationID IS NOT NULL
                                 OR a.EvaluationResponseAnswerID IS NOT NULL
                                THEN w.WorkshopID END) AS Workshops,
            COUNT(DISTINCT e.WorkshopEvaluationID)
              + COUNT(DISTINCT a.EvaluationResponseAnswerID) AS Responses
       FROM ref.EvalType et
       LEFT JOIN core.Workshop w ON w.EvalTypeID = et.EvalTypeID
       LEFT JOIN core.WorkshopEvalQuestion e
              ON e.WorkshopID = w.WorkshopID AND e.WorkshopEvalRating IS NOT NULL
       LEFT JOIN core.EvaluationResponseAnswer a
              ON a.EvalQuestID = e.EvalQuestID
             AND a.Rating IS NOT NULL
             AND a.EvaluationResponseID IN (
                   SELECT EvaluationResponseID FROM core.EvaluationResponse r
                    WHERE r.WorkshopID = w.WorkshopID)
      GROUP BY et.EvalTypeID, et.WorkshopType
      ORDER BY et.WorkshopType`,
  );

  return r.recordset.map((row) => ({
    evalTypeId: row.EvalTypeID,
    name: row.WorkshopType,
    workshops: row.Workshops,
    responses: row.Responses,
  }));
}

/** The newest school year that has any evaluation data, for the default filter. */
export async function latestYearWithEvaluations(): Promise<number | null> {
  const r = await query<{ id: number }>(
    `SELECT TOP 1 sy.SchoolYearID AS id
       FROM ref.SchoolYear sy
      WHERE EXISTS (
              SELECT 1
                FROM core.Workshop w
                JOIN core.WorkshopEvalQuestion e ON e.WorkshopID = w.WorkshopID
               WHERE w.SchoolYearID = sy.SchoolYearID
                 AND e.WorkshopEvalRating IS NOT NULL)
         OR EXISTS (
              SELECT 1
                FROM core.Workshop w
                JOIN core.EvaluationResponse r ON r.WorkshopID = w.WorkshopID
                JOIN core.EvaluationResponseAnswer a
                  ON a.EvaluationResponseID = r.EvaluationResponseID
               WHERE w.SchoolYearID = sy.SchoolYearID
                 AND a.Rating IS NOT NULL)
      ORDER BY sy.SchoolYear DESC`,
  );
  return r.recordset[0]?.id ?? null;
}

/**
 * Headline numbers for the filter.
 *
 * A distribution, never a bare average: the ratings skew heavily to 4 and 5,
 * so an average sits near 4.5 and says nothing. The average is returned only
 * alongside the distribution that qualifies it.
 */
export async function summary(filter: EvaluationFilter): Promise<EvaluationSummary> {
  const where = whereClause(filter);

  const ratings = await query<{ Rating: number; N: number }>(
    `SELECT x.Rating, COUNT(*) AS N
       FROM (
             SELECT e.WorkshopEvalRating AS Rating, w.WorkshopID
               FROM core.WorkshopEvalQuestion e
               JOIN core.Workshop w ON w.WorkshopID = e.WorkshopID
              WHERE e.WorkshopEvalRating IS NOT NULL ${where.sql}
             UNION ALL
             SELECT a.Rating, w.WorkshopID
               FROM core.EvaluationResponseAnswer a
               JOIN core.EvaluationResponse r
                 ON r.EvaluationResponseID = a.EvaluationResponseID
               JOIN core.Workshop w ON w.WorkshopID = r.WorkshopID
              WHERE a.Rating IS NOT NULL ${where.sql}
            ) x
      GROUP BY x.Rating
      ORDER BY x.Rating`,
    where.params,
  );

  const counts = new Map<number, number>();
  let responses = 0;
  let weighted = 0;
  for (const row of ratings.recordset) {
    counts.set(row.Rating, row.N);
    responses += row.N;
    weighted += row.Rating * row.N;
  }

  const distribution = [1, 2, 3, 4, 5].map((rating) => ({
    rating,
    count: counts.get(rating) ?? 0,
  }));

  const workshopRow = await query<{ Workshops: number }>(
    `SELECT COUNT(DISTINCT w.WorkshopID) AS Workshops
       FROM core.Workshop w
      WHERE (EXISTS (SELECT 1 FROM core.WorkshopEvalQuestion e
                      WHERE e.WorkshopID = w.WorkshopID
                        AND e.WorkshopEvalRating IS NOT NULL)
          OR EXISTS (SELECT 1 FROM core.EvaluationResponse r
                      WHERE r.WorkshopID = w.WorkshopID))
        ${where.sql}`,
    where.params,
  );

  const commentRow = await query<{ Comments: number }>(
    `SELECT (SELECT COUNT(*) FROM core.WorkshopLikedMost t
              JOIN core.Workshop w ON w.WorkshopID = t.WorkshopID
             WHERE t.LikedMost IS NOT NULL ${where.sql})
          + (SELECT COUNT(*) FROM core.WorkshopLikedLeast t
              JOIN core.Workshop w ON w.WorkshopID = t.WorkshopID
             WHERE t.LikedLeast IS NOT NULL ${where.sql})
          + (SELECT COUNT(*) FROM core.WorkshopPractice t
              JOIN core.Workshop w ON w.WorkshopID = t.WorkshopID
             WHERE t.WorkshopPractice IS NOT NULL ${where.sql})
          + (SELECT COUNT(*) FROM core.WorkshopComment t
              JOIN core.Workshop w ON w.WorkshopID = t.WorkshopID
             WHERE t.Comment IS NOT NULL ${where.sql})
          + (SELECT COUNT(*) FROM core.WorkshopPresenterComment t
              JOIN core.Workshop w ON w.WorkshopID = t.WorkshopID
             WHERE t.PresenterComment IS NOT NULL ${where.sql})
          + (SELECT COUNT(*) FROM core.EvaluationResponseAnswer a
              JOIN core.EvaluationResponse r
                ON r.EvaluationResponseID = a.EvaluationResponseID
              JOIN core.Workshop w ON w.WorkshopID = r.WorkshopID
             WHERE a.AnswerText IS NOT NULL ${where.sql}) AS Comments`,
    where.params,
  );

  const workshops = workshopRow.recordset[0]?.Workshops ?? 0;
  const comments = commentRow.recordset[0]?.Comments ?? 0;

  return {
    responses,
    workshops,
    distribution,
    avg: responses > 0 ? Math.round((weighted / responses) * 100) / 100 : null,
    comments,
    emptyReason: emptyReason(responses, comments, filter),
  };
}

/**
 * Says why a result is empty, in terms the reader can act on.
 *
 * A blank table looks like a broken screen. Naming the filter that produced
 * nothing turns it into information.
 */
function emptyReason(
  responses: number,
  comments: number,
  filter: EvaluationFilter,
): string | null {
  if (responses > 0 || comments > 0) return null;
  if (filter.workshopId != null) {
    return 'This workshop has no evaluations recorded.';
  }
  if (filter.evalTypeId != null) {
    return 'This evaluation type has no responses for the selected school year.';
  }
  return 'No evaluations were recorded for the selected school year.';
}

/**
 * Ratings by question, legacy and new pooled together.
 *
 * The union is the whole point of `EvalQuestID`: a legacy row and a new answer
 * to the same question land in the same bucket. New free-text questions with
 * no legacy counterpart have no `EvalQuestID` and appear only in the
 * free-text tabs, which is correct — they are new questions.
 */
export async function byQuestion(filter: EvaluationFilter): Promise<EvaluationQuestionRow[]> {
  const where = whereClause(filter);

  const r = await query<{
    EvalQuestID: number | null;
    EvalQuestion: string;
    EvalType: string | null;
    Responses: number;
    R1: number;
    R2: number;
    R3: number;
    R4: number;
    R5: number;
    Avg: number | null;
  }>(
    `SELECT x.EvalQuestID,
            x.EvalQuestion,
            x.EvalType,
            COUNT(*) AS Responses,
            SUM(CASE WHEN x.Rating = 1 THEN 1 ELSE 0 END) AS R1,
            SUM(CASE WHEN x.Rating = 2 THEN 1 ELSE 0 END) AS R2,
            SUM(CASE WHEN x.Rating = 3 THEN 1 ELSE 0 END) AS R3,
            SUM(CASE WHEN x.Rating = 4 THEN 1 ELSE 0 END) AS R4,
            SUM(CASE WHEN x.Rating = 5 THEN 1 ELSE 0 END) AS R5,
            CONVERT(decimal(4,2), AVG(CAST(x.Rating AS decimal(4,2)))) AS Avg
       FROM (
             SELECT q.EvalQuestID,
                    LTRIM(RTRIM(q.EvalQuestion)) AS EvalQuestion,
                    et.WorkshopType AS EvalType,
                    e.WorkshopEvalRating AS Rating
               FROM core.WorkshopEvalQuestion e
               JOIN core.Workshop w ON w.WorkshopID = e.WorkshopID
               JOIN core.EvalQuestion q ON q.EvalQuestID = e.EvalQuestID
               LEFT JOIN ref.EvalType et ON et.EvalTypeID = q.EvaluationTypeID
              WHERE e.WorkshopEvalRating IS NOT NULL ${where.sql}
             UNION ALL
             SELECT q.EvalQuestID,
                    LTRIM(RTRIM(q.EvalQuestion)) AS EvalQuestion,
                    et.WorkshopType AS EvalType,
                    a.Rating
               FROM core.EvaluationResponseAnswer a
               JOIN core.EvaluationResponse r
                 ON r.EvaluationResponseID = a.EvaluationResponseID
               JOIN core.Workshop w ON w.WorkshopID = r.WorkshopID
               JOIN core.EvalQuestion q ON q.EvalQuestID = a.EvalQuestID
               LEFT JOIN ref.EvalType et ON et.EvalTypeID = q.EvaluationTypeID
              WHERE a.Rating IS NOT NULL ${where.sql}
            ) x
      GROUP BY x.EvalQuestID, x.EvalQuestion, x.EvalType
      ORDER BY Responses DESC, x.EvalQuestion`,
    where.params,
  );

  return r.recordset.map((row) => ({
    evalQuestId: row.EvalQuestID,
    question: row.EvalQuestion,
    evalType: row.EvalType,
    responses: row.Responses,
    r1: row.R1,
    r2: row.R2,
    r3: row.R3,
    r4: row.R4,
    r5: row.R5,
    avg: row.Avg,
  }));
}

/**
 * The five free-text tables, read through one function.
 *
 * Each kind names its table and column rather than taking them from the
 * caller: the table name is interpolated into SQL, so it must come from this
 * fixed map and never from a request parameter.
 */
const FREE_TEXT: Record<EvaluationFreeTextKind, { table: string; column: string }> = {
  likedMost: { table: 'WorkshopLikedMost', column: 'LikedMost' },
  likedLeast: { table: 'WorkshopLikedLeast', column: 'LikedLeast' },
  practices: { table: 'WorkshopPractice', column: 'WorkshopPractice' },
  comments: { table: 'WorkshopComment', column: 'Comment' },
  presenterComments: { table: 'WorkshopPresenterComment', column: 'PresenterComment' },
};

export function isFreeTextKind(value: string): value is EvaluationFreeTextKind {
  return Object.hasOwn(FREE_TEXT, value);
}

export async function freeText(
  kind: EvaluationFreeTextKind,
  filter: EvaluationFilter,
  limit = 500,
): Promise<EvaluationFreeTextRow[]> {
  const { table, column } = FREE_TEXT[kind];
  const where = whereClause(filter);
  const params = { ...where.params, lim: { type: sql.Int, value: limit } as SqlParam };

  const r = await query<{
    WorkshopID: number;
    WorkshopCode: string | null;
    WorkshopName: string | null;
    StartDate: string | null;
    EvalType: string | null;
    Text: string;
  }>(
    `SELECT TOP (@lim)
            w.WorkshopID,
            w.WorkshopCode,
            n.WorkshopName,
            CONVERT(varchar(10), w.StartDate, 23) AS StartDate,
            et.WorkshopType AS EvalType,
            t.${column} AS Text
       FROM core.${table} t
       JOIN core.Workshop w ON w.WorkshopID = t.WorkshopID
       LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
       LEFT JOIN ref.EvalType et ON et.EvalTypeID = w.EvalTypeID
      WHERE t.${column} IS NOT NULL
        AND LTRIM(RTRIM(t.${column})) <> ''
        ${where.sql}
      ORDER BY w.StartDate DESC, w.WorkshopID DESC`,
    params,
  );

  const rows: EvaluationFreeTextRow[] = r.recordset.map((row) => ({
    workshopId: row.WorkshopID,
    workshopCode: row.WorkshopCode,
    workshopName: row.WorkshopName ?? '(untitled)',
    startDate: row.StartDate,
    evalType: row.EvalType,
    text: row.Text,
  }));

  // New free-text answers live in EvaluationResponseAnswer, not in the legacy
  // tables. Only the kinds that have a legacy equivalent are pooled here, so a
  // new "one thing we could improve" answer shows up under Liked least.
  const newRows = await newFreeText(kind, filter, limit);
  return [...rows, ...newRows]
    .sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? ''))
    .slice(0, limit);
}

/**
 * Free-text answers collected through an evaluation link.
 *
 * Matched to a legacy kind by the label of the question they answered. A new
 * question with no legacy equivalent is not shown here — it belongs to the
 * form that asked it, and inventing a bucket for it would misrepresent the
 * history it is being compared with.
 */
async function newFreeText(
  kind: EvaluationFreeTextKind,
  filter: EvaluationFilter,
  limit: number,
): Promise<EvaluationFreeTextRow[]> {
  const patterns: Record<EvaluationFreeTextKind, string[]> = {
    likedMost: ['%like%most%', '%most useful%'],
    likedLeast: ['%improve%', '%least%'],
    practices: ['%practice%', '%apply%'],
    comments: ['%comment%', '%anything else%'],
    presenterComments: [],
  };
  const match = patterns[kind];
  if (!match.length) return [];

  const where = whereClause(filter);
  const entries: [string, SqlParam][] = Object.entries(where.params);
  entries.push(p('lim', limit, sql.Int));
  const likeClauses = match
    .map((_, i) => {
      entries.push(p(`pat${i}`, match[i]!, sql.NVarChar(200)));
      return `q.Label LIKE @pat${i}`;
    })
    .join(' OR ');

  const r = await query<{
    WorkshopID: number;
    WorkshopCode: string | null;
    WorkshopName: string | null;
    StartDate: string | null;
    EvalType: string | null;
    Text: string;
  }>(
    `SELECT TOP (@lim)
            w.WorkshopID,
            w.WorkshopCode,
            n.WorkshopName,
            CONVERT(varchar(10), w.StartDate, 23) AS StartDate,
            et.WorkshopType AS EvalType,
            a.AnswerText AS Text
       FROM core.EvaluationResponseAnswer a
       JOIN core.EvaluationResponse r
         ON r.EvaluationResponseID = a.EvaluationResponseID
       JOIN core.Workshop w ON w.WorkshopID = r.WorkshopID
       JOIN core.FormQuestion q ON q.FormQuestionID = a.FormQuestionID
       LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
       LEFT JOIN ref.EvalType et ON et.EvalTypeID = w.EvalTypeID
      WHERE a.AnswerText IS NOT NULL
        AND LTRIM(RTRIM(a.AnswerText)) <> ''
        AND (${likeClauses})
        ${where.sql}
      ORDER BY r.SubmittedAt DESC`,
    bind(entries),
  );

  return r.recordset.map((row) => ({
    workshopId: row.WorkshopID,
    workshopCode: row.WorkshopCode,
    workshopName: row.WorkshopName ?? '(untitled)',
    startDate: row.StartDate,
    evalType: row.EvalType,
    text: row.Text,
  }));
}

/**
 * Workshops for the picker, newest first, with whether each has concluded.
 *
 * `concluded` is what gates the evaluation link: an evaluation of a workshop
 * that has not happened yet asks people to rate something they have not seen.
 * A workshop with neither date set cannot be evaluated.
 */
export async function listWorkshops(filter: EvaluationFilter): Promise<EvaluationWorkshopOption[]> {
  const where = whereClause(filter);

  const r = await query<{
    WorkshopID: number;
    WorkshopCode: string | null;
    WorkshopName: string | null;
    StartDate: string | null;
    EndDate: string | null;
    SchoolYear: string | null;
    EvalType: string | null;
    Concluded: number;
    Responses: number;
  }>(
    `SELECT w.WorkshopID,
            w.WorkshopCode,
            n.WorkshopName,
            CONVERT(varchar(10), w.StartDate, 23) AS StartDate,
            CONVERT(varchar(10), w.EndDate, 23) AS EndDate,
            sy.SchoolYear,
            et.WorkshopType AS EvalType,
            CASE WHEN COALESCE(w.EndDate, w.StartDate) IS NOT NULL
                  AND COALESCE(w.EndDate, w.StartDate) < SYSUTCDATETIME()
                 THEN 1 ELSE 0 END AS Concluded,
            (SELECT COUNT(*) FROM core.EvaluationResponse r
              WHERE r.WorkshopID = w.WorkshopID) AS Responses
       FROM core.Workshop w
       LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
       LEFT JOIN ref.SchoolYear sy ON sy.SchoolYearID = w.SchoolYearID
       LEFT JOIN ref.EvalType et ON et.EvalTypeID = w.EvalTypeID
      WHERE 1 = 1 ${where.sql}
      ORDER BY w.StartDate DESC, w.WorkshopID DESC`,
    where.params,
  );

  return r.recordset.map((row) => ({
    workshopId: row.WorkshopID,
    workshopCode: row.WorkshopCode,
    workshopName: row.WorkshopName ?? '(untitled)',
    startDate: row.StartDate,
    endDate: row.EndDate,
    schoolYear: row.SchoolYear,
    evalType: row.EvalType,
    concluded: row.Concluded === 1,
    responses: row.Responses,
  }));
}

/**
 * The legacy questions for a workshop's evaluation type, in the order the
 * printed sheet asks them.
 *
 * Used to seed a new evaluation form and to print the folder builder's
 * evaluation sheet. `EvalQuestion` carries leading tabs on the Standardized
 * set, so the text is trimmed here rather than at every call site.
 */
export async function questionsForEvalType(
  evalTypeId: number | null,
): Promise<{ evalQuestId: number; question: string; num: number }[]> {
  if (evalTypeId == null) return [];
  const r = await query<{ EvalQuestID: number; EvalQuestion: string; EvalQuestNum: number }>(
    `SELECT EvalQuestID, LTRIM(RTRIM(EvalQuestion)) AS EvalQuestion, EvalQuestNum
       FROM core.EvalQuestion
      WHERE EvaluationTypeID = @et AND IsActive = 1
      ORDER BY EvalQuestNum`,
    { et: { type: sql.Int, value: evalTypeId } },
  );
  return r.recordset.map((row) => ({
    evalQuestId: row.EvalQuestID,
    question: row.EvalQuestion,
    num: row.EvalQuestNum,
  }));
}

/** Summary counts recorded alongside an evaluation (adults, children, …). */
export async function summaryCounts(
  workshopId: number,
): Promise<{ label: string; count: number; sessionNum: number | null }[]> {
  const r = await query<{ Label: string | null; Count: number | null; CountSessionNum: number | null }>(
    `SELECT c.CountType AS Label, s.[Count], s.CountSessionNum
       FROM core.WorkshopSummaryCount s
       LEFT JOIN ref.SummaryCountType c ON c.SummaryCountTypeID = s.CountTypeID
      WHERE s.WorkshopID = @ws
      ORDER BY c.CountType, s.CountSessionNum`,
    { ws: { type: sql.Int, value: workshopId } },
  );
  return r.recordset.map((row) => ({
    label: row.Label ?? '(unknown)',
    count: row.Count ?? 0,
    sessionNum: row.CountSessionNum,
  }));
}
