import { Router } from 'express';
import { z } from 'zod';
import { query, sql, type SqlParam } from '../db.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import {
  answersForTrainingRequest,
  saveTrainingRequestFormAnswers,
  trainingRequestFormVersion,
} from '../services/forms.js';
import {
  IMPORT_FIELDS,
  IMPORT_FIELD_LABELS,
  guessMapping,
  isBlankRow,
  mapRow,
  parseCsv,
  parseSheetLink,
  sheetCsvUrl,
  validateImportedRequest,
  type ImportField,
} from '../services/spreadsheet-import.js';

/**
 * Training requests: an agency asking Project Enlightenment to deliver a
 * workshop on-site.
 *
 * The workflow is quote -> schedule -> invoice, but the four child tables are
 * imported history rather than something staff edit here: this screen is the
 * request itself, its contact log, and read-only views of what was quoted,
 * scheduled and paid.
 */
export const trainingRequestsRouter = Router();

const EDIT_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EDITOR'] as const;

/**
 * Which screen is asking. `trainingRequest` and `tpcRequest` are stored in the
 * same table, so each screen filters to its own form kind. `all` is used by
 * nothing in the UI but keeps the parameter honest for reporting.
 */
const kindQuery = z.enum(['all', 'trainingRequest', 'tpcRequest']).default('all');

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().trim().optional(),
  status: z.enum(['all', 'active', 'inactive', 'invoiced', 'uninvoiced']).default('all'),
  sort: z.enum(['recent', 'oldest', 'agency']).default('recent'),
  kind: kindQuery,
});

/**
 * `ParticipantCount` is NVARCHAR in the legacy table — values like "20-30" —
 * so it is written as free text rather than coerced to a number. Narrowing it
 * would lose data nobody has reviewed yet.
 */
const writeSchema = z.object({
  agencyId: z.number().int().positive().nullable().optional(),
  requestDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
  requestedBy: z.string().max(100).nullable().optional(),
  requestPhone: z.string().max(14).nullable().optional(),
  requestExt: z.number().int().nonnegative().nullable().optional(),
  requestEmail: z
    .string()
    .max(100)
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email')
    .nullable()
    .optional(),
  description: z.string().max(4000).nullable().optional(),
  participantCount: z.string().max(255).nullable().optional(),
  invoiceNum: z.string().max(10).nullable().optional(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
  amtDue: z.number().nullable().optional(),
  isActive: z.boolean().optional(),
});

/** camelCase field -> column, and the SQL type to bind it as. */
const COLUMNS: Record<string, { column: string; type: () => SqlParam['type'] }> = {
  agencyId: { column: 'AgencyID', type: () => sql.Int },
  requestDate: { column: 'RequestDate', type: () => sql.Date },
  requestedBy: { column: 'RequestedBy', type: () => sql.NVarChar(100) },
  requestPhone: { column: 'RequestPhone', type: () => sql.NVarChar(14) },
  requestExt: { column: 'RequestExt', type: () => sql.Int },
  requestEmail: { column: 'RequestEmail', type: () => sql.NVarChar(100) },
  description: { column: 'Description', type: () => sql.NVarChar(sql.MAX) },
  participantCount: { column: 'ParticipantCount', type: () => sql.NVarChar(255) },
  invoiceNum: { column: 'InvoiceNum', type: () => sql.NVarChar(10) },
  invoiceDate: { column: 'InvoiceDate', type: () => sql.Date },
  dueDate: { column: 'DueDate', type: () => sql.Date },
  amtDue: { column: 'AmtDue', type: () => sql.Decimal(19, 4) },
  isActive: { column: 'IsActive', type: () => sql.Bit },
};

const STATUS_FILTERS: Record<string, string> = {
  all: '',
  active: 'AND t.IsActive = 1',
  inactive: 'AND t.IsActive = 0',
  invoiced: 'AND t.InvoiceNum IS NOT NULL',
  uninvoiced: 'AND t.InvoiceNum IS NULL',
};

const SORTS: Record<string, string> = {
  recent: 't.RequestDate DESC',
  oldest: 't.RequestDate ASC',
  agency: 'a.AgencyName ASC',
};

/**
 * The form kind a request came from, as a correlated subquery.
 *
 * A request is linked to its form only through the answers it produced:
 * FormAnswer -> FormQuestion -> FormTemplateVersion -> FormTemplate. Rows with
 * no answers (hand-entered or imported from Access) have no kind and belong to
 * neither screen, so a kind filter excludes them.
 */
const KIND_SUBQUERY = `(SELECT TOP 1 ft.Kind
           FROM core.FormAnswer fa
           JOIN core.FormQuestion fq ON fq.FormQuestionID = fa.FormQuestionID
           JOIN core.FormTemplateVersion fv ON fv.FormTemplateVersionID = fq.FormTemplateVersionID
           JOIN core.FormTemplate ft ON ft.FormTemplateID = fv.FormTemplateID
          WHERE fa.TrainingRequestID = t.TrainingRequestID)`;

/**
 * The same subquery for a query whose request table is not aliased `t`
 * (the link-target lookup). Column references are unqualified.
 */
const KIND_SUBQUERY_UNALIASED = `(SELECT TOP 1 ft.Kind
           FROM core.FormAnswer fa
           JOIN core.FormQuestion fq ON fq.FormQuestionID = fa.FormQuestionID
           JOIN core.FormTemplateVersion fv ON fv.FormTemplateVersionID = fq.FormTemplateVersionID
           JOIN core.FormTemplate ft ON ft.FormTemplateID = fv.FormTemplateID
          WHERE fa.TrainingRequestID = TrainingRequestID)`;

/**
 * The search + status + kind filters shared by the list and the calendar, so
 * the two views always agree on what "matching" means. Every column is aliased
 * to `t` (request) and `a` (agency) in both queries.
 */
function buildFilters(
  q: string | undefined,
  status: string,
  kind: string = 'all',
): { sql: string; params: Record<string, SqlParam> } {
  const where: string[] = ['1 = 1'];
  const params: Record<string, SqlParam> = {};

  if (q) {
    // The request's own columns, plus the answers the requester typed (the
    // TPC Universals's contact name, address and consultant live only there).
    where.push(
      `(a.AgencyName LIKE @q OR t.RequestedBy LIKE @q OR t.InvoiceNum LIKE @q
        OR t.RequestEmail LIKE @q OR t.Description LIKE @q
        OR EXISTS (SELECT 1 FROM core.FormAnswer fq
                    WHERE fq.TrainingRequestID = t.TrainingRequestID
                      AND fq.AnswerText LIKE @q))`,
    );
    params.q = { type: sql.NVarChar(260), value: `%${q}%` };
  }
  if (STATUS_FILTERS[status]) where.push(STATUS_FILTERS[status].replace(/^AND /, ''));
  if (kind !== 'all') {
    where.push(`${KIND_SUBQUERY} = @kind`);
    params.kind = { type: sql.NVarChar(30), value: kind };
  }

  return { sql: `WHERE ${where.join(' AND ')}`, params };
}

/**
 * @openapi
 * /api/training-requests:
 *   get:
 *     tags: [Training requests]
 *     summary: List training requests
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: pageSize, schema: { type: integer, default: 25, maximum: 200 } }
 *       - { in: query, name: q, schema: { type: string }, description: Agency, contact or invoice number }
 *       - { in: query, name: status, schema: { type: string, enum: [all, active, inactive, invoiced, uninvoiced] } }
 *       - { in: query, name: sort, schema: { type: string, enum: [recent, oldest, agency] } }
 *       - { in: query, name: kind, schema: { type: string, enum: [all, trainingRequest, tpcRequest] }, description: Which form produced the request }
 *     responses:
 *       200:
 *         description: Paginated requests
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { $ref: '#/components/schemas/TrainingRequestSummary' } }
 *                 page: { type: integer }
 *                 pageSize: { type: integer }
 *                 total: { type: integer }
 *                 counts: { type: object }
 */
trainingRequestsRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const parsed = listQuery.safeParse(req.query);

    if (!parsed.success) {
      res.status(422).json({
        error: 'validation_failed',
        message: 'Invalid query parameters',
        details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }

    const { page, pageSize, q, status, sort, kind } = parsed.data;

    const { sql: whereSql, params } = buildFilters(q, status, kind);

    const count = await query<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM core.TrainingRequest t
         LEFT JOIN core.Agency a ON a.AgencyID = t.AgencyID
         ${whereSql}`,
      params,
    );

    // Counts for the status chips. Deliberately unfiltered by status so the
    // chip totals describe the whole set, matching the search box — but
    // filtered by kind, so the TPC screen's chips count only TPC requests.
    const { sql: countWhereSql, params: countParams } = buildFilters(q, 'all', kind);
    const counts = await query<{
      all: number;
      active: number;
      invoiced: number;
      uninvoiced: number;
    }>(
      // SUM over zero rows is NULL, not 0 — which is exactly the state a new
      // screen starts in. Coalesce so the chips always get a number.
      `SELECT COUNT(*) AS [all],
              ISNULL(SUM(CASE WHEN t.IsActive = 1 THEN 1 ELSE 0 END), 0) AS active,
              ISNULL(SUM(CASE WHEN t.InvoiceNum IS NOT NULL THEN 1 ELSE 0 END), 0) AS invoiced,
              ISNULL(SUM(CASE WHEN t.InvoiceNum IS NULL THEN 1 ELSE 0 END), 0) AS uninvoiced
         FROM core.TrainingRequest t
         LEFT JOIN core.Agency a ON a.AgencyID = t.AgencyID
        ${countWhereSql}`,
      countParams,
    );

    const rows = await query(
      `SELECT t.TrainingRequestID, t.AgencyID, a.AgencyName,
              t.RequestDate, t.RequestedBy, t.RequestEmail, t.RequestPhone,
              t.Description,
              t.ParticipantCount, t.InvoiceNum, t.InvoiceDate, t.DueDate,
              t.AmtDue, t.IsActive,
              ${KIND_SUBQUERY} AS Kind,
              (SELECT COUNT(*) FROM core.TrainingRequestQuote qq
                WHERE qq.TrainingRequestID = t.TrainingRequestID) AS QuoteCount,
              (SELECT COUNT(*) FROM core.TrainingRequestScheduled ss
                WHERE ss.TrainingRequestID = t.TrainingRequestID)
              + (SELECT COUNT(*) FROM core.TrainingRequestTpcLink tl
                  WHERE tl.TrainingRequestID = t.TrainingRequestID) AS ScheduledCount,
              (SELECT COUNT(*) FROM core.TrainingRequestContact cc
                WHERE cc.TrainingRequestID = t.TrainingRequestID) AS ContactCount
         FROM core.TrainingRequest t
         LEFT JOIN core.Agency a ON a.AgencyID = t.AgencyID
         ${whereSql}
        ORDER BY ${SORTS[sort]}, t.TrainingRequestID DESC
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      {
        ...params,
        offset: { type: sql.Int, value: (page - 1) * pageSize },
        limit: { type: sql.Int, value: pageSize },
      },
    );

    res.json({
      data: rows.recordset,
      page,
      pageSize,
      total: count.recordset[0]?.n ?? 0,
      counts: counts.recordset[0] ?? { all: 0, active: 0, invoiced: 0, uninvoiced: 0 },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Calendar range. Bounded on purpose: the UI never needs more than a few
 * months, and an unbounded range would pull the whole table.
 */
const calendarQuery = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
    q: z.string().trim().optional(),
    status: z.enum(['all', 'active', 'inactive', 'invoiced', 'uninvoiced']).default('all'),
    kind: kindQuery,
  })
  .refine((v) => v.from <= v.to, { message: '`from` must not be after `to`', path: ['from'] })
  .refine(
    (v) => (new Date(v.to).getTime() - new Date(v.from).getTime()) / 86_400_000 <= 400,
    { message: 'Range must be 400 days or fewer', path: ['to'] },
  );

/**
 * @openapi
 * /api/training-requests/calendar:
 *   get:
 *     tags: [Training requests]
 *     summary: Training requests in a date range, for the calendar view
 *     description: >
 *       Keyed on `TrainingRequest.RequestDate` — one entry per request, on the
 *       day it was asked for. Requests with no RequestDate cannot be placed on
 *       a calendar and are reported in `undated` rather than silently dropped.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: from, required: true, schema: { type: string, format: date } }
 *       - { in: query, name: to, required: true, schema: { type: string, format: date } }
 *       - { in: query, name: q, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string, enum: [all, active, inactive, invoiced, uninvoiced] } }
 *       - { in: query, name: kind, schema: { type: string, enum: [all, trainingRequest, tpcRequest] } }
 *     responses:
 *       200:
 *         description: Calendar entries plus the count of undated requests
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { $ref: '#/components/schemas/TrainingRequestCalendarEntry' } }
 *                 undated: { type: integer, description: Matching requests with no RequestDate }
 *       422: { description: Invalid range }
 */
trainingRequestsRouter.get('/calendar', requireAuth, async (req, res, next) => {
  try {
    const parsed = calendarQuery.safeParse(req.query);

    if (!parsed.success) {
      res.status(422).json({
        error: 'validation_failed',
        message: 'Invalid query parameters',
        details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }

    const { from, to, q, status, kind } = parsed.data;
    const { sql: whereSql, params } = buildFilters(q, status, kind);

    const rows = await query<{
      TrainingRequestID: number;
      AgencyName: string | null;
      RequestedBy: string | null;
      RequestDate: Date;
      ParticipantCount: string | null;
      InvoiceNum: string | null;
      IsActive: boolean;
      QuoteCount: number;
      ScheduledCount: number;
    }>(
      `SELECT t.TrainingRequestID, a.AgencyName, t.RequestedBy, t.RequestDate,
              t.ParticipantCount, t.InvoiceNum, t.IsActive,
              (SELECT COUNT(*) FROM core.TrainingRequestQuote qq
                WHERE qq.TrainingRequestID = t.TrainingRequestID) AS QuoteCount,
              (SELECT COUNT(*) FROM core.TrainingRequestScheduled ss
                WHERE ss.TrainingRequestID = t.TrainingRequestID)
              + (SELECT COUNT(*) FROM core.TrainingRequestTpcLink tl
                  WHERE tl.TrainingRequestID = t.TrainingRequestID) AS ScheduledCount
         FROM core.TrainingRequest t
         LEFT JOIN core.Agency a ON a.AgencyID = t.AgencyID
         ${whereSql}
           AND t.RequestDate >= @from AND t.RequestDate <= @to
        ORDER BY t.RequestDate, a.AgencyName`,
      {
        ...params,
        from: { type: sql.Date, value: from },
        to: { type: sql.Date, value: to },
      },
    );

    // Same filters, but counting what the calendar cannot show.
    const undated = await query<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM core.TrainingRequest t
         LEFT JOIN core.Agency a ON a.AgencyID = t.AgencyID
        ${whereSql}
           AND t.RequestDate IS NULL`,
      params,
    );

    res.json({
      data: rows.recordset.map((r) => ({
        trainingRequestId: r.TrainingRequestID,
        agencyName: r.AgencyName,
        requestedBy: r.RequestedBy,
        date: r.RequestDate.toISOString().slice(0, 10),
        participantCount: r.ParticipantCount,
        invoiceNum: r.InvoiceNum,
        isActive: r.IsActive,
        quoteCount: r.QuoteCount,
        scheduledCount: r.ScheduledCount,
      })),
      undated: undated.recordset[0]?.n ?? 0,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * The questions of the training-request form in use, flattened for the
 * drawer's editable Form answers tab. Empty when no such form exists, in
 * which case the drawer falls back to the built-in question set.
 */
async function trainingRequestFormQuestions() {
  const version = await trainingRequestFormVersion();
  if (!version) return [];
  const pageTitle = new Map(version.pages.map((p) => [p.formPageId, p.title]));
  return version.questions.map((q) => ({
    questionKey: q.questionKey,
    label: q.label,
    helpText: q.helpText,
    placeholder: q.placeholder,
    fieldType: q.fieldType,
    isRequired: q.isRequired,
    options: q.options,
    maxLength: q.maxLength,
    pageTitle: q.pageId ? (pageTitle.get(q.pageId) ?? null) : null,
    branchOnQuestionKey: q.branchOnQuestionKey,
    branchOptionValue: q.branchOptionValue,
  }));
}

/**
 * @openapi
 * /api/training-requests/import/preview:
 *   post:
 *     tags: [Training requests]
 *     summary: Preview a Google Sheet of training requests
 *     description: >
 *       Fetches the sheet as CSV, returns its headers and rows, and guesses a
 *       column for each training request field. Nothing is written.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Headers, rows and suggested mapping }
 *       422: { description: Link could not be read or the sheet is not public }
 */
const importLinkSchema = z.object({ link: z.string().trim().min(1).max(2000) });

/** Fetches the sheet as CSV, with a timeout so a slow Google cannot hang the request. */
async function fetchSheetCsv(link: string): Promise<{ headers: string[]; rows: string[][] }> {
  const parsed = parseSheetLink(link);
  if (!parsed) {
    throw Object.assign(new Error('That does not look like a Google Sheets link.'), { status: 422 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch(sheetCsvUrl(parsed), { signal: controller.signal, redirect: 'follow' });
  } catch {
    throw Object.assign(new Error('Could not reach Google Sheets. Check the link and try again.'), {
      status: 422,
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  // Google answers a private sheet with an HTML sign-in page rather than a 4xx.
  if (!res.ok || /^\s*<(!doctype|html)/i.test(text)) {
    throw Object.assign(
      new Error('The sheet is not shared publicly. Set link sharing to "Anyone with the link can view" and try again.'),
      { status: 422 },
    );
  }

  const table = parseCsv(text).filter((r) => !isBlankRow(r));
  if (table.length === 0) {
    throw Object.assign(new Error('The sheet is empty.'), { status: 422 });
  }

  return { headers: table[0]!, rows: table.slice(1) };
}

trainingRequestsRouter.post(
  '/import/preview',
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
    try {
      const parsed = importLinkSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({ error: 'validation_failed', message: 'Paste a spreadsheet link' });
        return;
      }

      const { headers, rows } = await fetchSheetCsv(parsed.data.link);
      const mapping = guessMapping(headers);

      res.json({
        headers,
        rows: rows.slice(0, 500),
        totalRows: rows.length,
        mapping,
        fields: IMPORT_FIELDS.map((f) => ({ key: f, label: IMPORT_FIELD_LABELS[f] })),
      });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 422) {
        res.status(422).json({ error: 'validation_failed', message: (err as Error).message });
        return;
      }
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/import:
 *   post:
 *     tags: [Training requests]
 *     summary: Import training requests from mapped rows
 *     description: >
 *       Creates one core.TrainingRequest per row. Agency names are matched to
 *       existing agencies (case-insensitive); a name with no match is reported
 *       back rather than creating an agency.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Imported count plus any skipped rows }
 *       422: { description: Validation failed }
 */
const importCommitSchema = z.object({
  /** Raw sheet rows and the column mapping staff confirmed in the preview. */
  rows: z.array(z.array(z.string().nullable())).min(1).max(500),
  mapping: z.record(z.string(), z.number().int().nonnegative().nullable()),
});

type ImportRowResult = { index: number; error: string };

trainingRequestsRouter.post(
  '/import',
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
    try {
      const parsed = importCommitSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({ error: 'validation_failed', message: 'No rows to import' });
        return;
      }

      // Agency lookup once, case-insensitively, so a row's school name is
      // matched without a query per row.
      const agencies = await query<{ AgencyID: number; AgencyName: string | null }>(
        'SELECT AgencyID, AgencyName FROM core.Agency',
      );
      const agencyByName = new Map<string, number>();
      for (const a of agencies.recordset) {
        if (a.AgencyName) agencyByName.set(a.AgencyName.trim().toLowerCase(), a.AgencyID);
      }

      let imported = 0;
      const skipped: ImportRowResult[] = [];
      const unknownAgencies = new Set<string>();

      const mapping: Partial<Record<ImportField, number>> = {};
      for (const field of IMPORT_FIELDS) {
        const idx = parsed.data.mapping[field];
        if (typeof idx === 'number' && idx >= 0) mapping[field] = idx;
      }

      for (let i = 0; i < parsed.data.rows.length; i++) {
        const cells = parsed.data.rows[i]!.map((c) => c ?? '');
        if (isBlankRow(cells)) continue;

        const row = mapRow(cells, mapping);
        const issues = validateImportedRequest(row);
        if (issues.length > 0) {
          skipped.push({ index: i, error: issues.map((x) => x.message).join('; ') });
          continue;
        }

        let agencyId: number | null = null;
        if (row.agencyName) {
          agencyId = agencyByName.get(row.agencyName.toLowerCase()) ?? null;
          if (agencyId === null) {
            unknownAgencies.add(row.agencyName);
            skipped.push({ index: i, error: `No agency named "${row.agencyName}"` });
            continue;
          }
        }

        const created = await query(
          `INSERT INTO core.TrainingRequest
             (TrainingRequestID, AgencyID, RequestDate, RequestedBy, RequestPhone,
              RequestExt, RequestEmail, Description, ParticipantCount, InvoiceNum,
              InvoiceDate, DueDate, AmtDue, IsActive)
           OUTPUT INSERTED.TrainingRequestID
           SELECT ISNULL(MAX(TrainingRequestID), 0) + 1,
                  @agencyId, @requestDate, @requestedBy, @requestPhone, @requestExt,
                  @requestEmail, @description, @participantCount, @invoiceNum,
                  @invoiceDate, @dueDate, @amtDue, @isActive
             FROM core.TrainingRequest WITH (UPDLOCK, HOLDLOCK)`,
          {
            agencyId: { type: sql.Int, value: agencyId },
            requestDate: { type: sql.Date, value: row.requestDate },
            requestedBy: { type: sql.NVarChar(100), value: row.requestedBy },
            requestPhone: { type: sql.NVarChar(14), value: row.requestPhone },
            requestExt: { type: sql.Int, value: row.requestExt },
            requestEmail: { type: sql.NVarChar(100), value: row.requestEmail },
            description: { type: sql.NVarChar(sql.MAX), value: row.description },
            participantCount: { type: sql.NVarChar(255), value: row.participantCount },
            invoiceNum: { type: sql.NVarChar(10), value: row.invoiceNum },
            invoiceDate: { type: sql.Date, value: row.invoiceDate },
            dueDate: { type: sql.Date, value: row.dueDate },
            amtDue: { type: sql.Decimal(19, 4), value: row.amtDue },
            isActive: { type: sql.Bit, value: row.isActive },
          },
        );
        if (created.rowsAffected[0]) imported++;
      }

      res.json({
        imported,
        skipped,
        unknownAgencies: [...unknownAgencies],
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/{id}:
 *   get:
 *     tags: [Training requests]
 *     summary: Get a training request with its history
 *     description: >
 *       Returns the request plus its quotes, contact log, scheduled workshops
 *       and payments. The child rows are imported history and are read-only
 *       here.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: Request detail }
 *       404: { description: Not found }
 */
trainingRequestsRouter.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }

    const head = await query(
      `SELECT t.*, a.AgencyName, a.AgencyShortName, a.AgencyPhone,
              ${KIND_SUBQUERY} AS Kind
         FROM core.TrainingRequest t
         LEFT JOIN core.Agency a ON a.AgencyID = t.AgencyID
        WHERE t.TrainingRequestID = @id`,
      { id: { type: sql.Int, value: id } },
    );

    const row = head.recordset[0];
    if (!row) {
      res.status(404).json({ error: 'not_found', message: 'Training request not found' });
      return;
    }

    const [quotes, contacts, scheduled, payments] = await Promise.all([      query(
        `SELECT q.TrainingRequestQuoteID, q.WorkshopTypeID, e.WorkshopType,
                q.TopicRequested, q.Location, q.NumStudents, q.NumSessions,
                q.DatesRequested, q.TimesRequested, q.Duration, q.SpecialEquip, q.RequestAmt
           FROM core.TrainingRequestQuote q
           LEFT JOIN ref.EvalType e ON e.EvalTypeID = q.WorkshopTypeID
          WHERE q.TrainingRequestID = @id
          ORDER BY q.TrainingRequestQuoteID`,
        { id: { type: sql.Int, value: id } },
      ),
      query(
        `SELECT TrainingRequestContactID, ContactDate, Note
           FROM core.TrainingRequestContact
          WHERE TrainingRequestID = @id
          ORDER BY ContactDate DESC, TrainingRequestContactID DESC`,
        { id: { type: sql.Int, value: id } },
      ),
      query(
        // A workshop link (TrainingRequestScheduled) and a TPC Universal link
        // (TrainingRequestTpcLink, migration 043) are two tables because the
        // workshop link's WorkshopID has a foreign key to core.Workshop. The
        // two are returned as one list, tagged with LinkKind.
        `SELECT s.WorkshopID, s.ScheduledOn, 'workshop' AS LinkKind,
                w.WorkshopCode, w.StartDate, n.WorkshopName
           FROM core.TrainingRequestScheduled s
           LEFT JOIN core.Workshop w ON w.WorkshopID = s.WorkshopID
           LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
          WHERE s.TrainingRequestID = @id
         UNION ALL
         SELECT l.TpcRequestID AS WorkshopID, l.ScheduledOn, 'tpcRequest' AS LinkKind,
                NULL AS WorkshopCode, tr.RequestDate AS StartDate,
                a.AgencyName AS WorkshopName
           FROM core.TrainingRequestTpcLink l
           LEFT JOIN core.TrainingRequest tr ON tr.TrainingRequestID = l.TpcRequestID
           LEFT JOIN core.Agency a ON a.AgencyID = tr.AgencyID
          WHERE l.TrainingRequestID = @id
          ORDER BY ScheduledOn`,
        { id: { type: sql.Int, value: id } },
      ),
      query(
        `SELECT p.PaymentID, p.PaymentTotal AS Amount, p.PaidDate AS PaymentDate, pm.PaymentMethod
           FROM core.TrainingRequestPayment trp
           JOIN core.Payment p ON p.PaymentID = trp.PaymentID
           LEFT JOIN ref.PaymentMethod pm ON pm.PaymentMethodID = p.PaymentMethodID
          WHERE trp.TrainingRequestID = @id
          ORDER BY p.PaidDate`,
        { id: { type: sql.Int, value: id } },
      ),
    ]);

    res.json({
      ...row,
      quotes: quotes.recordset,
      contacts: contacts.recordset,
      scheduled: scheduled.recordset,
      payments: payments.recordset,
      /** The submitted form's answers, grouped by page. Empty for older requests. */
      formAnswers: await answersForTrainingRequest(id),
      formQuestions: await trainingRequestFormQuestions(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/training-requests:
 *   post:
 *     tags: [Training requests]
 *     summary: Create a training request
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Created }
 *       422: { description: Validation failed }
 */
trainingRequestsRouter.post('/', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  try {
    const parsed = writeSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(422).json({
        error: 'validation_failed',
        message: 'Invalid training request',
        details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }

    const cols: string[] = [];
    const vals: string[] = [];
    const params: Record<string, SqlParam> = {};

    for (const [key, value] of Object.entries(parsed.data)) {
      const def = COLUMNS[key];
      if (!def) continue;
      cols.push(def.column);
      vals.push(`@${key}`);
      params[key] = { type: def.type(), value: value ?? null };
    }

    // TrainingRequestID is not IDENTITY — the legacy key was preserved by the
    // ETL. The id is allocated in the same statement as the insert, so two
    // concurrent creates cannot both read the same maximum.
    const created = await query<{ TrainingRequestID: number }>(
      `INSERT INTO core.TrainingRequest (TrainingRequestID, ${cols.join(', ')})
       OUTPUT INSERTED.TrainingRequestID
       SELECT ISNULL(MAX(TrainingRequestID), 0) + 1, ${vals.join(', ')}
         FROM core.TrainingRequest WITH (UPDLOCK, HOLDLOCK)`,
      params,
    );

    res.status(201).json({ trainingRequestId: created.recordset[0]!.TrainingRequestID });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/training-requests/{id}:
 *   patch:
 *     tags: [Training requests]
 *     summary: Update a training request
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       204: { description: Updated }
 *       404: { description: Not found }
 */
trainingRequestsRouter.patch(
  '/:id',
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const parsed = writeSchema.partial().safeParse(req.body);

      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }
      if (!parsed.success) {
        res.status(422).json({
          error: 'validation_failed',
          message: 'Invalid training request',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
        return;
      }

      const sets: string[] = [];
      const params: Record<string, SqlParam> = { id: { type: sql.Int, value: id } };

      for (const [key, value] of Object.entries(parsed.data)) {
        const def = COLUMNS[key];
        if (!def) continue;
        sets.push(`${def.column} = @${key}`);
        params[key] = { type: def.type(), value: value ?? null };
      }

      if (sets.length === 0) {
        res.status(422).json({ error: 'validation_failed', message: 'No fields supplied' });
        return;
      }

      const r = await query(
        `UPDATE core.TrainingRequest SET ${sets.join(', ')} WHERE TrainingRequestID = @id`,
        params,
      );

      if ((r.rowsAffected[0] ?? 0) === 0) {
        res.status(404).json({ error: 'not_found', message: 'Training request not found' });
        return;
      }
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/{id}/answers:
 *   patch:
 *     tags: [Training requests]
 *     summary: Save the Form answers on a training request
 *     description: >
 *       Writes the answers keyed by question key to core.FormAnswer. An empty
 *       value removes that answer; questions not in the body are left alone.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       204: { description: Saved }
 *       404: { description: Not found }
 *       422: { description: Validation failed }
 */
const answersPatchSchema = z.object({
  answers: z.record(z.string(), z.union([z.string(), z.array(z.string()), z.null()])),
});

trainingRequestsRouter.patch(
  '/:id/answers',
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const parsed = answersPatchSchema.safeParse(req.body);

      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }
      if (!parsed.success) {
        res.status(422).json({
          error: 'validation_failed',
          message: 'Invalid form answers',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
        return;
      }

      const exists = await query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM core.TrainingRequest WHERE TrainingRequestID = @id',
        { id: { type: sql.Int, value: id } },
      );
      if ((exists.recordset[0]?.n ?? 0) === 0) {
        res.status(404).json({ error: 'not_found', message: 'Training request not found' });
        return;
      }

      await saveTrainingRequestFormAnswers(id, parsed.data.answers);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/{id}:
 *   delete:
 *     tags: [Training requests]
 *     summary: Delete a training request
 *     description: >
 *       For removing duplicates and mistakes. Refused when the request has
 *       quotes, scheduled workshops, payments or a contact log, because
 *       deleting it would take that history with it. Only a request still
 *       carrying nothing but its own details can be removed.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       204: { description: Deleted }
 *       404: { description: Not found }
 *       409: { description: Has history that would be lost }
 */
trainingRequestsRouter.delete(
  '/:id',
  requireAuth,
  requireRole('SUPER_ADMIN', 'ADMIN'),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }

      const exists = await query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM core.TrainingRequest WHERE TrainingRequestID = @id',
        { id: { type: sql.Int, value: id } },
      );
      if ((exists.recordset[0]?.n ?? 0) === 0) {
        res.status(404).json({ error: 'not_found', message: 'Training request not found' });
        return;
      }

      // The child tables are imported history. A request that has any is part
      // of the record, not a duplicate, so it is not deletable here.
      const deps = await query<{
        Quotes: number;
        Scheduled: number;
        Payments: number;
        Contacts: number;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM core.TrainingRequestQuote     WHERE TrainingRequestID = @id) AS Quotes,
           (SELECT COUNT(*) FROM core.TrainingRequestScheduled WHERE TrainingRequestID = @id)
           + (SELECT COUNT(*) FROM core.TrainingRequestTpcLink WHERE TrainingRequestID = @id) AS Scheduled,
           (SELECT COUNT(*) FROM core.TrainingRequestPayment   WHERE TrainingRequestID = @id) AS Payments,
           (SELECT COUNT(*) FROM core.TrainingRequestContact   WHERE TrainingRequestID = @id) AS Contacts`,
        { id: { type: sql.Int, value: id } },
      );

      const d = deps.recordset[0]!;
      if (d.Quotes > 0 || d.Scheduled > 0 || d.Payments > 0 || d.Contacts > 0) {
        res.status(409).json({
          error: 'conflict',
          message:
            `This request has ${d.Quotes} quote(s), ${d.Scheduled} scheduled workshop(s), ` +
            `${d.Payments} payment(s) and ${d.Contacts} contact log entr(ies). ` +
            'Close it instead of deleting it, so that history is kept.',
          details: [
            { path: 'quotes', message: String(d.Quotes) },
            { path: 'scheduled', message: String(d.Scheduled) },
            { path: 'payments', message: String(d.Payments) },
            { path: 'contacts', message: String(d.Contacts) },
          ],
        });
        return;
      }

      // Form answers belong to the request itself, so they go with it. Done
      // first because the foreign key would otherwise block the delete.
      await query('DELETE FROM core.FormAnswer WHERE TrainingRequestID = @id', {
        id: { type: sql.Int, value: id },
      });
      await query('DELETE FROM core.TrainingRequest WHERE TrainingRequestID = @id', {
        id: { type: sql.Int, value: id },
      });

      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/{id}/contacts:
 *   post:
 *     tags: [Training requests]
 *     summary: Log a contact against a request
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       201: { description: Created }
 */
trainingRequestsRouter.post(
  '/:id/contacts',
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const parsed = z
        .object({
          contactDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
          note: z.string().max(2000).nullable().optional(),
        })
        .safeParse(req.body);

      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }
      if (!parsed.success) {
        res.status(422).json({
          error: 'validation_failed',
          message: 'A contact date is required',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
        return;
      }

      const exists = await query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM core.TrainingRequest WHERE TrainingRequestID = @id',
        { id: { type: sql.Int, value: id } },
      );
      if ((exists.recordset[0]?.n ?? 0) === 0) {
        res.status(404).json({ error: 'not_found', message: 'Training request not found' });
        return;
      }

      const created = await query<{ id: number }>(
        `INSERT INTO core.TrainingRequestContact
                (TrainingRequestContactID, TrainingRequestID, ContactDate, Note)
         OUTPUT INSERTED.TrainingRequestContactID AS id
         SELECT ISNULL(MAX(TrainingRequestContactID), 0) + 1, @id, @date, @note
           FROM core.TrainingRequestContact WITH (UPDLOCK, HOLDLOCK)`,
        {
          id: { type: sql.Int, value: id },
          date: { type: sql.Date, value: parsed.data.contactDate },
          note: { type: sql.NVarChar(sql.MAX), value: parsed.data.note ?? null },
        },
      );

      res.status(201).json({ contactId: created.recordset[0]!.id });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/{id}/linkable:
 *   get:
 *     tags: [Training requests]
 *     summary: Search workshops and TPC Universals to link to a request
 *     description: >
 *       Candidates for the "Link a workshop or TPC Universal" picker: scheduled
 *       workshops (matched on name, code or agency) and other TPC Universals
 *       requests (matched on agency, requester or description). The request
 *       itself and anything already linked to it are left out.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: q, schema: { type: string } }
 *     responses:
 *       200: { description: Matching candidates }
 *       404: { description: Not found }
 */
trainingRequestsRouter.get(
  '/:id/linkable',
  requireAuth,
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }

      const exists = await query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM core.TrainingRequest WHERE TrainingRequestID = @id',
        { id: { type: sql.Int, value: id } },
      );
      if ((exists.recordset[0]?.n ?? 0) === 0) {
        res.status(404).json({ error: 'not_found', message: 'Training request not found' });
        return;
      }

      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const like = q ? `%${q}%` : null;

      const [workshops, tpcRequests] = await Promise.all([
        query<{
          WorkshopID: number;
          WorkshopName: string | null;
          WorkshopCode: string | null;
          StartDate: Date | null;
          AgencyName: string | null;
        }>(
          `SELECT TOP 25 w.WorkshopID, n.WorkshopName, w.WorkshopCode,
                  w.StartDate, a.AgencyName
             FROM core.Workshop w
             LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
             LEFT JOIN core.Agency a ON a.AgencyID = w.AgencyID
            WHERE (@like IS NULL
                   OR n.WorkshopName LIKE @like
                   OR w.WorkshopCode LIKE @like
                   OR a.AgencyName LIKE @like)
              AND NOT EXISTS (
                    SELECT 1 FROM core.TrainingRequestScheduled s
                     WHERE s.TrainingRequestID = @id AND s.WorkshopID = w.WorkshopID)
            ORDER BY CASE WHEN w.StartDate >= CAST(SYSUTCDATETIME() AS date) THEN 0 ELSE 1 END,
                     w.StartDate DESC, n.WorkshopName ASC`,

          {
            id: { type: sql.Int, value: id },
            like: { type: sql.NVarChar(260), value: like },
          },
        ),
        query<{
          TrainingRequestID: number;
          AgencyName: string | null;
          RequestedBy: string | null;
          RequestDate: Date | null;
        }>(
          `SELECT TOP 25 t.TrainingRequestID, a.AgencyName, t.RequestedBy, t.RequestDate
             FROM core.TrainingRequest t
             LEFT JOIN core.Agency a ON a.AgencyID = t.AgencyID
            WHERE t.TrainingRequestID <> @id
              AND ${KIND_SUBQUERY} = 'tpcRequest'
              AND (@like IS NULL
                   OR a.AgencyName LIKE @like
                   OR t.RequestedBy LIKE @like
                   OR t.Description LIKE @like)
              AND NOT EXISTS (
                    SELECT 1 FROM core.TrainingRequestTpcLink l
                     WHERE l.TrainingRequestID = @id AND l.TpcRequestID = t.TrainingRequestID)
            ORDER BY t.RequestDate DESC`,
          {
            id: { type: sql.Int, value: id },
            like: { type: sql.NVarChar(260), value: like },
          },
        ),
      ]);

      res.json({
        data: [
          ...workshops.recordset.map((w) => ({
            kind: 'workshop' as const,
            id: w.WorkshopID,
            label: w.WorkshopName ?? `Workshop ${w.WorkshopID}`,
            detail: w.WorkshopCode,
            date: w.StartDate ? w.StartDate.toISOString().slice(0, 10) : null,
            agencyName: w.AgencyName,
          })),
          ...tpcRequests.recordset.map((t) => ({
            kind: 'tpcRequest' as const,
            id: t.TrainingRequestID,
            label: t.AgencyName ?? `TPC request ${t.TrainingRequestID}`,
            detail: t.RequestedBy,
            date: t.RequestDate ? t.RequestDate.toISOString().slice(0, 10) : null,
            agencyName: t.AgencyName,
          })),
        ],
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/{id}/scheduled:
 *   post:
 *     tags: [Training requests]
 *     summary: Link a workshop or TPC Universal to a training request
 *     description: >
 *       Records that a workshop was scheduled for this request, or links a
 *       TPC Universal (another request of the tpcRequest kind). The request's
 *       Stage pill follows the link, so it flips to "Scheduled" with no status
 *       column. A pair that is already linked is a 409.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               workshopId: { type: integer }
 *               tpcRequestId: { type: integer }
 *     responses:
 *       201: { description: Linked }
 *       404: { description: Request or target not found }
 *       409: { description: Already linked }
 */
const linkSchema = z
  .object({
    workshopId: z.number().int().positive().optional(),
    tpcRequestId: z.number().int().positive().optional(),
  })
  .refine((v) => (v.workshopId ? 1 : 0) + (v.tpcRequestId ? 1 : 0) === 1, {
    message: 'Send exactly one of workshopId or tpcRequestId',
  });

trainingRequestsRouter.post(
  '/:id/scheduled',
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const parsed = linkSchema.safeParse(req.body);

      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }
      if (!parsed.success) {
        res.status(422).json({
          error: 'validation_failed',
          message: 'Send exactly one of workshopId or tpcRequestId',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
        return;
      }

      // A TPC Universal is another core.TrainingRequest of the tpcRequest
      // kind; it is stored in the same link table as a workshop, so the
      // existing relationship and Stage pill logic work unchanged.
      const targetId = parsed.data.workshopId ?? parsed.data.tpcRequestId!;
      const isTpc = parsed.data.tpcRequestId !== undefined;

      const requestExists = await query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM core.TrainingRequest WHERE TrainingRequestID = @id',
        { id: { type: sql.Int, value: id } },
      );
      if ((requestExists.recordset[0]?.n ?? 0) === 0) {
        res.status(404).json({ error: 'not_found', message: 'Training request not found' });
        return;
      }

      if (isTpc) {
        if (targetId === id) {
          res.status(422).json({
            error: 'validation_failed',
            message: 'A request cannot link to itself.',
          });
          return;
        }
        const target = await query<{ n: number }>(
          `SELECT COUNT(*) AS n
             FROM core.TrainingRequest t
            WHERE t.TrainingRequestID = @tid AND ${KIND_SUBQUERY} = 'tpcRequest'`,
          { tid: { type: sql.Int, value: targetId } },
        );
        if ((target.recordset[0]?.n ?? 0) === 0) {
          res.status(404).json({ error: 'not_found', message: 'TPC Universal not found' });
          return;
        }
      } else {
        const workshopExists = await query<{ n: number }>(
          'SELECT COUNT(*) AS n FROM core.Workshop WHERE WorkshopID = @wid',
          { wid: { type: sql.Int, value: targetId } },
        );
        if ((workshopExists.recordset[0]?.n ?? 0) === 0) {
          res.status(404).json({ error: 'not_found', message: 'Workshop not found' });
          return;
        }
      }

      // The pair is the primary key (migrations 042/043). Check first so the
      // friendly message wins over the constraint error, and still catch the
      // constraint for the concurrent case.
      const already = isTpc
        ? await query<{ n: number }>(
            `SELECT COUNT(*) AS n
               FROM core.TrainingRequestTpcLink
              WHERE TrainingRequestID = @id AND TpcRequestID = @wid`,
            {
              id: { type: sql.Int, value: id },
              wid: { type: sql.Int, value: targetId },
            },
          )
        : await query<{ n: number }>(
            `SELECT COUNT(*) AS n
               FROM core.TrainingRequestScheduled
              WHERE TrainingRequestID = @id AND WorkshopID = @wid`,
            {
              id: { type: sql.Int, value: id },
              wid: { type: sql.Int, value: targetId },
            },
          );
      if ((already.recordset[0]?.n ?? 0) > 0) {
        res.status(409).json({
          error: 'conflict',
          message: isTpc
            ? 'That TPC Universal is already linked to this request.'
            : 'That workshop is already linked to this request.',
        });
        return;
      }

      try {
        await query(
          isTpc
            ? `INSERT INTO core.TrainingRequestTpcLink (TrainingRequestID, TpcRequestID, ScheduledOn)
               VALUES (@id, @wid, SYSUTCDATETIME())`
            : `INSERT INTO core.TrainingRequestScheduled (TrainingRequestID, WorkshopID, ScheduledOn)
               VALUES (@id, @wid, SYSUTCDATETIME())`,
          {
            id: { type: sql.Int, value: id },
            wid: { type: sql.Int, value: targetId },
          },
        );
      } catch (err) {
        const num = (err as { number?: number }).number;
        if (num === 2627 || num === 2601) {
          res.status(409).json({
            error: 'conflict',
            message: isTpc
              ? 'That TPC Universal is already linked to this request.'
              : 'That workshop is already linked to this request.',
          });
          return;
        }
        throw err;
      }

      res.status(201).json({
        trainingRequestId: id,
        ...(isTpc ? { tpcRequestId: targetId } : { workshopId: targetId }),
        scheduledOn: new Date().toISOString().slice(0, 10),
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/training-requests/{id}/scheduled/{workshopId}:
 *   delete:
 *     tags: [Training requests]
 *     summary: Unlink a workshop or TPC Universal from a training request
 *     description: >
 *       Removes the link only. The workshop or TPC Universal itself is kept —
 *       it is a real record and may have registrations or other history.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: path, name: workshopId, required: true, schema: { type: integer } }
 *     responses:
 *       204: { description: Unlinked }
 *       404: { description: Link not found }
 */
trainingRequestsRouter.delete(
  '/:id/scheduled/:workshopId',
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const workshopId = Number(req.params.workshopId);
      if (!Number.isInteger(id) || !Number.isInteger(workshopId)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }

      // The id may be a workshop link or a TPC Universal link; the two live
      // in separate tables (migration 043).
      const removedWorkshop = await query(
        `DELETE FROM core.TrainingRequestScheduled
          WHERE TrainingRequestID = @id AND WorkshopID = @wid`,
        {
          id: { type: sql.Int, value: id },
          wid: { type: sql.Int, value: workshopId },
        },
      );
      const removedTpc = await query(
        `DELETE FROM core.TrainingRequestTpcLink
          WHERE TrainingRequestID = @id AND TpcRequestID = @wid`,
        {
          id: { type: sql.Int, value: id },
          wid: { type: sql.Int, value: workshopId },
        },
      );
      if ((removedWorkshop.rowsAffected[0] ?? 0) === 0 && (removedTpc.rowsAffected[0] ?? 0) === 0) {
        res.status(404).json({ error: 'not_found', message: 'That link does not exist on this request.' });
        return;
      }

      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);
