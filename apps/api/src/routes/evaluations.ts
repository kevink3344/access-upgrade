import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { query, sql } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import {
  byQuestion,
  freeText,
  isFreeTextKind,
  latestYearWithEvaluations,
  listTypes,
  listWorkshops,
  questionsForEvalType,
  summary,
  summaryCounts,
  type EvaluationFilter,
} from '../services/evaluations.js';

/**
 * Evaluation surveys — the staff side.
 *
 * Read-only except for creating the public link that collects responses. The
 * public endpoints live in routes/public.ts.
 *
 * See docs/plans/evaluations.md.
 */

export const evaluationsRouter = Router();

const filterSchema = z.object({
  schoolYearId: z.coerce.number().int().positive().optional(),
  evalTypeId: z.coerce.number().int().positive().optional(),
  workshopId: z.coerce.number().int().positive().optional(),
});

function parseFilter(raw: unknown): EvaluationFilter | null {
  const parsed = filterSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    schoolYearId: parsed.data.schoolYearId ?? null,
    evalTypeId: parsed.data.evalTypeId ?? null,
    workshopId: parsed.data.workshopId ?? null,
  };
}

/** 16 URL-safe characters — unguessable and short enough to paste. */
function newSlug(): string {
  return crypto.randomBytes(12).toString('base64url').slice(0, 16);
}

/**
 * @openapi
 * /api/evaluations/types:
 *   get:
 *     tags: [Evaluations]
 *     summary: Evaluation types with their data coverage
 *     description: >
 *       Every evaluation type, with the workshops and responses it has ever
 *       received. Three of the seven have a question catalog but no responses;
 *       the screen uses this to say so rather than returning an empty table.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Types }
 */
evaluationsRouter.get('/types', requireAuth, async (_req, res, next) => {
  try {
    res.json({ data: await listTypes() });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/evaluations/default-year:
 *   get:
 *     tags: [Evaluations]
 *     summary: Newest school year with evaluation data
 *     description: >
 *       Opening on the current school year would land on an empty table, since
 *       2025-26 and 2026-27 have no evaluations. This is the year the screen
 *       should default to.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Year id, or null }
 */
evaluationsRouter.get('/default-year', requireAuth, async (_req, res, next) => {
  try {
    res.json({ schoolYearId: await latestYearWithEvaluations() });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/evaluations/summary:
 *   get:
 *     tags: [Evaluations]
 *     summary: Headline numbers for a filter
 *     description: >
 *       Response count, workshop count, the 1–5 distribution and the average
 *       that qualifies it. A distribution is always returned; the average is
 *       never shown alone because the ratings skew to 4 and 5.
 *     parameters:
 *       - { in: query, name: schoolYearId, schema: { type: integer } }
 *       - { in: query, name: evalTypeId, schema: { type: integer } }
 *       - { in: query, name: workshopId, schema: { type: integer } }
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Summary }
 */
evaluationsRouter.get('/summary', requireAuth, async (req, res, next) => {
  try {
    const filter = parseFilter(req.query);
    if (!filter) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid filter' });
      return;
    }
    res.json(await summary(filter));
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/evaluations/by-question:
 *   get:
 *     tags: [Evaluations]
 *     summary: Rating distribution by question
 *     description: >
 *       Legacy ratings and new responses pooled by EvalQuestID, so a 2026
 *       answer to a question first asked in 2013 lands in the same bucket.
 *     parameters:
 *       - { in: query, name: schoolYearId, schema: { type: integer } }
 *       - { in: query, name: evalTypeId, schema: { type: integer } }
 *       - { in: query, name: workshopId, schema: { type: integer } }
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Rows }
 */
evaluationsRouter.get('/by-question', requireAuth, async (req, res, next) => {
  try {
    const filter = parseFilter(req.query);
    if (!filter) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid filter' });
      return;
    }
    res.json({ data: await byQuestion(filter) });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/evaluations/free-text:
 *   get:
 *     tags: [Evaluations]
 *     summary: Free-text evaluation answers
 *     description: >
 *       Reads one of the five free-text sources: liked most, liked least,
 *       practices, comments, or presenter notes. Presenter notes and general
 *       comments were not exposed anywhere before this screen.
 *     parameters:
 *       - { in: query, name: kind, required: true, schema: { type: string } }
 *       - { in: query, name: schoolYearId, schema: { type: integer } }
 *       - { in: query, name: evalTypeId, schema: { type: integer } }
 *       - { in: query, name: workshopId, schema: { type: integer } }
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Rows }
 */
evaluationsRouter.get('/free-text', requireAuth, async (req, res, next) => {
  try {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : '';
    if (!isFreeTextKind(kind)) {
      res.status(400).json({ error: 'bad_request', message: 'Unknown free-text kind' });
      return;
    }
    const filter = parseFilter(req.query);
    if (!filter) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid filter' });
      return;
    }
    res.json({ data: await freeText(kind, filter) });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/evaluations/workshops:
 *   get:
 *     tags: [Evaluations]
 *     summary: Workshops for the picker
 *     description: >
 *       Newest first, with whether each has concluded. Only a workshop that
 *       has concluded may be given an evaluation link.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Workshops }
 */
evaluationsRouter.get('/workshops', requireAuth, async (req, res, next) => {
  try {
    const filter = parseFilter(req.query);
    if (!filter) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid filter' });
      return;
    }
    res.json({ data: await listWorkshops(filter) });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/evaluations/workshops/{id}:
 *   get:
 *     tags: [Evaluations]
 *     summary: One workshop's evaluation detail
 *     description: >
 *       The legacy questions for the workshop's evaluation type, the summary
 *       counts recorded with it, and whether it has concluded.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Detail }
 *       404: { description: Not found }
 */
evaluationsRouter.get('/workshops/:id', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid workshop id' });
      return;
    }

    const r = await query<{
      WorkshopID: number;
      WorkshopCode: string | null;
      WorkshopName: string | null;
      EvalTypeID: number | null;
      EvalType: string | null;
      Concluded: number;
    }>(
      `SELECT w.WorkshopID, w.WorkshopCode, n.WorkshopName, w.EvalTypeID,
              et.WorkshopType AS EvalType,
              CASE WHEN COALESCE(w.EndDate, w.StartDate) IS NOT NULL
                    AND COALESCE(w.EndDate, w.StartDate) < SYSUTCDATETIME()
                   THEN 1 ELSE 0 END AS Concluded
         FROM core.Workshop w
         LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
         LEFT JOIN ref.EvalType et ON et.EvalTypeID = w.EvalTypeID
        WHERE w.WorkshopID = @id`,
      { id: { type: sql.Int, value: id } },
    );

    const row = r.recordset[0];
    if (!row) {
      res.status(404).json({ error: 'not_found', message: 'Workshop not found' });
      return;
    }

    res.json({
      workshopId: row.WorkshopID,
      workshopCode: row.WorkshopCode,
      workshopName: row.WorkshopName ?? '(untitled)',
      evalTypeId: row.EvalTypeID,
      evalType: row.EvalType,
      concluded: row.Concluded === 1,
      questions: await questionsForEvalType(row.EvalTypeID),
      summaryCounts: await summaryCounts(id),
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/*  The public evaluation link                                         */
/* ------------------------------------------------------------------ */

/**
 * The current (non-revoked) evaluation link for a workshop, if any.
 *
 * An evaluation link always carries both WorkshopID and FormTemplateID: the
 * evaluation is *about* a workshop, and the questions come from a form.
 */
async function currentLink(workshopId: number) {
  const r = await query<{
    RegistrationLinkID: number;
    Slug: string;
    IsActive: boolean;
    FormTemplateID: number;
    FormTemplateVersionID: number | null;
    CreatedAt: Date;
    Responses: number;
  }>(
    `SELECT TOP 1 l.RegistrationLinkID, l.Slug, l.IsActive, l.FormTemplateID,
                 l.FormTemplateVersionID, l.CreatedAt,
                 (SELECT COUNT(*) FROM core.EvaluationResponse r
                   WHERE r.RegistrationLinkID = l.RegistrationLinkID) AS Responses
       FROM core.WorkshopRegistrationLink l
       JOIN core.FormTemplate t ON t.FormTemplateID = l.FormTemplateID
      WHERE l.WorkshopID = @ws
        AND t.Kind = 'evaluation'
        AND l.RevokedAt IS NULL
      ORDER BY l.RegistrationLinkID DESC`,
    { ws: { type: sql.Int, value: workshopId } },
  );
  return r.recordset[0] ?? null;
}

/**
 * @openapi
 * /api/evaluations/workshops/{id}/link:
 *   get:
 *     tags: [Evaluations]
 *     summary: The workshop's evaluation link
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Link, or null }
 *   post:
 *     tags: [Evaluations]
 *     summary: Create or re-activate the workshop's evaluation link
 *     description: >
 *       Refuses a workshop that has not concluded: an evaluation of a
 *       workshop that has not happened asks people to rate something they
 *       have not seen. Enforced here, not only in the UI.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Link }
 *       400: { description: Workshop has not concluded }
 *       404: { description: Not found }
 */
evaluationsRouter.get('/workshops/:id/link', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid workshop id' });
      return;
    }
    const link = await currentLink(id);
    res.json({
      link: link
        ? {
            registrationLinkId: link.RegistrationLinkID,
            slug: link.Slug,
            isActive: link.IsActive,
            formTemplateId: link.FormTemplateID,
            formTemplateVersionId: link.FormTemplateVersionID,
            responses: link.Responses,
            createdAt: link.CreatedAt.toISOString(),
          }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

const createLinkSchema = z.object({
  /**
   * Re-activate an existing link rather than minting a new one, so a slug
   * already printed on a sheet keeps working.
   */
  reactivate: z.boolean().optional(),
});

evaluationsRouter.post('/workshops/:id/link', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid workshop id' });
      return;
    }
    const body = createLinkSchema.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid body' });
      return;
    }

    const w = await query<{
      WorkshopID: number;
      EvalTypeID: number | null;
      Concluded: number;
      HasDate: number;
    }>(
      `SELECT WorkshopID, EvalTypeID,
              CASE WHEN COALESCE(EndDate, StartDate) IS NOT NULL
                    AND COALESCE(EndDate, StartDate) < SYSUTCDATETIME()
                   THEN 1 ELSE 0 END AS Concluded,
              CASE WHEN COALESCE(EndDate, StartDate) IS NOT NULL THEN 1 ELSE 0 END AS HasDate
         FROM core.Workshop WHERE WorkshopID = @id`,
      { id: { type: sql.Int, value: id } },
    );
    const workshop = w.recordset[0];
    if (!workshop) {
      res.status(404).json({ error: 'not_found', message: 'Workshop not found' });
      return;
    }
    if (!workshop.HasDate) {
      res.status(400).json({
        error: 'bad_request',
        message: 'This workshop has no start or end date, so it cannot be evaluated yet.',
      });
      return;
    }
    if (workshop.Concluded !== 1) {
      res.status(400).json({
        error: 'bad_request',
        message: 'This workshop has not concluded yet. Evaluations open once it has.',
      });
      return;
    }

    const existing = await currentLink(id);
    if (existing && body.data.reactivate) {
      await query(
        `UPDATE core.WorkshopRegistrationLink SET IsActive = 1
          WHERE RegistrationLinkID = @id`,
        { id: { type: sql.Int, value: existing.RegistrationLinkID } },
      );
      const refreshed = await currentLink(id);
      res.json({
        link: {
          registrationLinkId: refreshed!.RegistrationLinkID,
          slug: refreshed!.Slug,
          isActive: refreshed!.IsActive,
          formTemplateId: refreshed!.FormTemplateID,
          formTemplateVersionId: refreshed!.FormTemplateVersionID,
          responses: refreshed!.Responses,
          createdAt: refreshed!.CreatedAt.toISOString(),
        },
      });
      return;
    }
    if (existing) {
      res.json({
        link: {
          registrationLinkId: existing.RegistrationLinkID,
          slug: existing.Slug,
          isActive: existing.IsActive,
          formTemplateId: existing.FormTemplateID,
          formTemplateVersionId: existing.FormTemplateVersionID,
          responses: existing.Responses,
          createdAt: existing.CreatedAt.toISOString(),
        },
      });
      return;
    }

    // Build the form from the workshop's evaluation type, so the questions a
    // respondent sees are the ones the results are recorded against.
    const template = await createEvaluationTemplate(
      id,
      workshop.EvalTypeID,
      req.user?.email ?? 'system',
    );
    const slug = newSlug();

    // The link pins the published version. Without this the public page
    // resolves no form and renders no questions.
    await query(
      `INSERT INTO core.WorkshopRegistrationLink
         (WorkshopID, FormTemplateID, FormTemplateVersionID, Slug, IsActive, CreatedBy)
       VALUES (@ws, @tpl, @ver, @slug, 1, @by)`,
      {
        ws: { type: sql.Int, value: id },
        tpl: { type: sql.Int, value: template.formTemplateId },
        ver: { type: sql.Int, value: template.versionId },
        slug: { type: sql.NVarChar(24), value: slug },
        by: { type: sql.NVarChar(100), value: req.user?.email ?? 'system' },
      },
    );

    const created = await currentLink(id);
    res.status(201).json({
      link: {
        registrationLinkId: created!.RegistrationLinkID,
        slug: created!.Slug,
        isActive: created!.IsActive,
        formTemplateId: created!.FormTemplateID,
        formTemplateVersionId: created!.FormTemplateVersionID,
        responses: created!.Responses,
        createdAt: created!.CreatedAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Creates an evaluation form for a workshop and publishes version 1.
 *
 * Questions are seeded from the workshop's evaluation type, each carrying the
 * `EvalQuestID` it mirrors so new answers pool with the legacy ones. A
 * workshop whose type has no catalog still gets a form — with the free-text
 * questions only — rather than an empty one.
 */
async function createEvaluationTemplate(
  workshopId: number,
  evalTypeId: number | null,
  actor: string,
): Promise<{ formTemplateId: number; versionId: number }> {
  const questions = await questionsForEvalType(evalTypeId);

  const name = `Evaluation — workshop ${workshopId}`;
  const tpl = await query<{ FormTemplateID: number }>(
    `INSERT INTO core.FormTemplate (FormTemplateID, Name, Kind, CreatedBy)
     OUTPUT INSERTED.FormTemplateID
     SELECT ISNULL(MAX(FormTemplateID), 0) + 1, @name, 'evaluation', @by
       FROM core.FormTemplate WITH (UPDLOCK, HOLDLOCK)`,
    {
      name: { type: sql.NVarChar(100), value: name },
      by: { type: sql.NVarChar(200), value: actor },
    },
  );
  const formTemplateId = tpl.recordset[0]!.FormTemplateID;

  const ver = await query<{ FormTemplateVersionID: number }>(
    `INSERT INTO core.FormTemplateVersion
       (FormTemplateVersionID, FormTemplateID, VersionNumber, PublishedAt, PublishedBy, CreatedBy)
     OUTPUT INSERTED.FormTemplateVersionID
     SELECT ISNULL(MAX(FormTemplateVersionID), 0) + 1, @tpl, 1, SYSUTCDATETIME(), @by, @by
       FROM core.FormTemplateVersion WITH (UPDLOCK, HOLDLOCK)`,
    {
      tpl: { type: sql.Int, value: formTemplateId },
      by: { type: sql.NVarChar(200), value: actor },
    },
  );
  const versionId = ver.recordset[0]!.FormTemplateVersionID;

  const drafts: { label: string; evalQuestId: number | null; fieldType: string; sortOrder: number }[] =
    questions.map((q, i) => ({
      label: q.question,
      evalQuestId: q.evalQuestId,
      fieldType: 'rating',
      sortOrder: i + 1,
    }));

  drafts.push({
    label: 'What is one thing we could improve?',
    evalQuestId: null,
    fieldType: 'longtext',
    sortOrder: drafts.length + 1,
  });

  for (const d of drafts) {
    const key = `q${d.sortOrder}`;
    await query(
      `INSERT INTO core.FormQuestion
         (FormQuestionID, FormTemplateVersionID, SortOrder, QuestionKey, Label,
          FieldType, IsRequired, EvalQuestID)
       SELECT ISNULL(MAX(FormQuestionID), 0) + 1, @ver, @sort, @key, @label,
              @type, 0, @eq
         FROM core.FormQuestion WITH (UPDLOCK, HOLDLOCK)`,
      {
        ver: { type: sql.Int, value: versionId },
        sort: { type: sql.Int, value: d.sortOrder },
        key: { type: sql.NVarChar(50), value: key },
        label: { type: sql.NVarChar(200), value: d.label },
        type: { type: sql.NVarChar(20), value: d.fieldType },
        eq: { type: sql.Int, value: d.evalQuestId },
      },
    );
  }

  return { formTemplateId, versionId };
}

/** Exposed for the public route, which needs the same slug lookup. */
export async function findEvaluationLinkBySlug(slug: string) {
  const r = await query<{
    RegistrationLinkID: number;
    WorkshopID: number;
    FormTemplateID: number;
    FormTemplateVersionID: number | null;
    IsActive: boolean;
    RevokedAt: Date | null;
  }>(
    `SELECT l.RegistrationLinkID, l.WorkshopID, l.FormTemplateID,
            l.FormTemplateVersionID, l.IsActive, l.RevokedAt
       FROM core.WorkshopRegistrationLink l
       JOIN core.FormTemplate t ON t.FormTemplateID = l.FormTemplateID
      WHERE l.Slug = @slug AND t.Kind = 'evaluation'`,
    { slug: { type: sql.NVarChar(24), value: slug } },
  );
  return r.recordset[0] ?? null;
}

