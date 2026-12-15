import { Router } from 'express';
import type express from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { query, sql } from '../db.js';
import type { FormTemplateKind } from '../services/forms.js';
import {
  decodeHeaderImage,
  loadHeaderImage,
  storeHeaderImage,
} from '../services/form-header.js';
import {
  answersForParticipant,
  answersForRegistration,
  answersForWorkshop,
  archiveTemplate,
  createTemplate,
  getVersion,
  listTemplates,
  listVersions,
  publishVersion,
  restoreTemplate,
  saveDraft,
  trainingRequestFormVersion,
  updateTemplate,
} from '../services/forms.js';
import { isHelpHtmlEmpty, sanitizeHelpHtml } from '../services/help-text.js';

export const formsRouter = Router();

/** Editing drafts is open to managers; publishing is not. */
const EDIT_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'] as const;
const PUBLISH_ROLES = ['SUPER_ADMIN', 'ADMIN'] as const;

const questionSchema = z.object({
  sortOrder: z.number().int().min(0),
  questionKey: z
    .string()
    .min(1)
    .max(50)
    // Built-in keys are camelCase (firstName); custom keys are snake_case.
    // Both are allowed, but no spaces or punctuation.
    .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Use letters, digits and underscores'),
  // 500, not 200: the TPC Universals's questions are fixed wording running to
  // several sentences, and the column is NVARCHAR(500) (migration 040).
  label: z.string().min(1, 'A label is required').max(500),
  /**
   * Rich text: a small subset of HTML from the Form Designer's editor.
   * 4000 characters of markup is roughly 800 visible characters — a long
   * bulleted list — and is sanitised again when the public page renders it.
   */
  helpText: z.string().max(4000).nullable().optional(),
  placeholder: z.string().max(500).nullable().optional(),
  fieldType: z.enum(['text', 'longtext', 'number', 'select', 'radio', 'checkbox', 'agency', 'session']),
  isRequired: z.boolean(),
  // A TPC option is a full sentence (the CEU agreement is 300 characters).
  options: z.array(z.string().min(1).max(500)).default([]),
  maxLength: z.number().int().positive().nullable().optional(),
  mapsToColumn: z.string().max(50).nullable().optional(),
  isBuiltIn: z.boolean().default(false),
  /** Question key whose answer gates this one. Null = always shown. */
  branchOnQuestionKey: z.string().max(50).nullable().optional(),
  branchOptionValue: z.string().max(500).nullable().optional(),
  /** Temporary page key from the editor; resolved to a FormPageID on save. */
  pageKey: z.string().max(50).nullable().optional(),
});

const pageSchema = z.object({
  key: z.string().min(1).max(50),
  title: z.string().min(1, 'A page title is required').max(100),
  subtitle: z.string().max(300).nullable().optional(),
});

/**
 * @openapi
 * /api/forms:
 *   get:
 *     tags: [Forms]
 *     summary: List form templates
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: includeArchived, schema: { type: boolean, default: false }, description: Include retired forms }
 *     responses:
 *       200: { description: Templates with their current version }
 */
formsRouter.get('/training-request/questions', requireAuth, async (_req, res, next) => {
  try {
    const version = await trainingRequestFormVersion();
    if (!version) {
      res.json([]);
      return;
    }
    const pageTitle = new Map(version.pages.map((p) => [p.formPageId, p.title]));
    res.json(
      version.questions.map((q) => ({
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
      })),
    );
  } catch (err) {
    next(err);
  }
});

formsRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const includeArchived = req.query.includeArchived === 'true' || req.query.includeArchived === '1';
    res.json({ data: await listTemplates(includeArchived) });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms:
 *   post:
 *     tags: [Forms]
 *     summary: Create a form template
 *     description: Seeds an unpublished v1 containing only the questions the public form always asks.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Created }
 */
formsRouter.post('/', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  try {
    const parsed = z
      .object({
        name: z.string().min(1, 'A name is required').max(100),
        description: z.string().max(500).nullable().optional(),
        kind: z.enum(['registration', 'trainingRequest', 'tpcRequest']).default('registration'),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(422).json({
        error: 'validation_failed',
        message: 'Invalid template',
        details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }

    const created = await createTemplate({
      name: parsed.data.name,
      description: parsed.data.description ?? null,
      actor: req.user!.email,
      kind: parsed.data.kind,
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}:
 *   patch:
 *     tags: [Forms]
 *     summary: Rename, describe or activate/deactivate a template
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       204: { description: Updated }
 */
formsRouter.patch('/:id', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }

    const parsed = z
      .object({
        name: z.string().min(1).max(100).optional(),
        description: z.string().max(500).nullable().optional(),
        isActive: z.boolean().optional(),
        /**
         * Rich text, sanitised here rather than trusted from the browser: the
         * same subset as question help text, rendered on a public page.
         * An empty result means "use the built-in sentence", stored as NULL.
         */
        introText: z
          .string()
          .max(4000)
          .nullable()
          .optional()
          .transform((v) => {
            if (v === undefined) return undefined;
            const clean = sanitizeHelpHtml(v);
            return isHelpHtmlEmpty(clean) ? null : clean;
          }),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(422).json({ error: 'validation_failed', message: 'Invalid template' });
      return;
    }

    await updateTemplate(id, parsed.data, req.user!.email);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/archive:
 *   post:
 *     tags: [Forms]
 *     summary: Archive a form (retire it without deleting anything)
 *     description: >
 *       The form, its versions and its answers all stay. It is hidden from the
 *       default list and from the registration-link picker, and can be
 *       restored. Refused while a registration link still uses it.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       204: { description: Archived }
 *       409: { description: In use by a registration link }
 */
formsRouter.post('/:id/archive', requireAuth, requireRole(...PUBLISH_ROLES), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }

    const result = await archiveTemplate(id, req.user!.email);
    if (!result.ok) {
      res.status(409).json({ error: 'conflict', message: result.reason });
      return;
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/restore:
 *   post:
 *     tags: [Forms]
 *     summary: Restore an archived form
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       204: { description: Restored }
 */
formsRouter.post('/:id/restore', requireAuth, requireRole(...PUBLISH_ROLES), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }
    await restoreTemplate(id, req.user!.email);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/versions:
 *   get:
 *     tags: [Forms]
 *     summary: Versions of a template, newest first
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Versions }
 */
formsRouter.get('/:id/versions', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }
    res.json({ data: await listVersions(id) });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/versions:
 *   post:
 *     tags: [Forms]
 *     summary: Save a new draft version from a question list
 *     description: >
 *       Always creates a new version rather than editing the current one,
 *       because a published version may already have answers pointing at its
 *       question ids.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Draft created }
 *       422: { description: Validation failed }
 */
formsRouter.post('/:id/versions', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }

    const parsed = z
      .object({
        questions: z.array(questionSchema).min(1),
        pages: z.array(pageSchema).max(20).default([]),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(422).json({
        error: 'validation_failed',
        message: 'Invalid questions',
        details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }

    // Publish-time rules, enforced here so a draft cannot be saved in a state
    // that could never be published.
    const problems: string[] = [];
    const keys = new Set<string>();

    for (const q of parsed.data.questions) {
      if (keys.has(q.questionKey)) {
        problems.push(`Duplicate question key "${q.questionKey}".`);
      }
      keys.add(q.questionKey);

      // A choice field needs options — unless it maps to a real column, in
      // which case its choices come from a database picker (agency) rather
      // than a static list.
      if (q.fieldType === 'select' || q.fieldType === 'radio' || q.fieldType === 'checkbox') {
        if (q.options.length === 0 && !q.mapsToColumn) {
          problems.push(`"${q.label}" is a ${q.fieldType} and needs at least one option.`);
        }
      } else if (q.fieldType === 'agency') {
        // The school picker is its own source; a static option list would be
        // ignored, so refuse one rather than silently dropping it.
        if (q.options.length > 0) {
          problems.push(`"${q.label}" is a School or Agency field and cannot have its own options.`);
        }
      } else if (q.fieldType === 'session') {
        // Session choices come from the workshop the link points at, so a
        // static list would be meaningless.
        if (q.options.length > 0) {
          problems.push(`"${q.label}" is a Session field and cannot have its own options.`);
        }
      } else if (q.placeholder && q.placeholder.length > 100) {
        problems.push(`"${q.label}" has a placeholder longer than 100 characters.`);
      }

      // A branch needs both halves, and must point at a question that exists
      // in this version and can actually produce the value being matched.
      if (q.branchOnQuestionKey || q.branchOptionValue) {
        if (!q.branchOnQuestionKey || !q.branchOptionValue) {
          problems.push(`"${q.label}" needs both a branching question and an option.`);
        } else {
          const parent = parsed.data.questions.find(
            (x) => x.questionKey === q.branchOnQuestionKey,
          );
          if (!parent) {
            problems.push(`"${q.label}" branches on "${q.branchOnQuestionKey}", which is not in this form.`);
          } else if (parent.questionKey === q.questionKey) {
            problems.push(`"${q.label}" cannot branch on itself.`);
          } else if (!parent.options.includes(q.branchOptionValue)) {
            problems.push(
              `"${q.label}" branches on "${q.branchOptionValue}", which is not an option of "${parent.label}".`,
            );
          }
        }
      }
    }

    // Pages: keys must be unique, and every question must name a page that
    // exists. A version with no pages is the page-less form, so a stray
    // pageKey there is a mistake rather than something to silently drop.
    const pageKeys = new Set<string>();
    for (const p of parsed.data.pages) {
      if (pageKeys.has(p.key)) problems.push(`Duplicate page "${p.title}".`);
      pageKeys.add(p.key);
    }
    for (const q of parsed.data.questions) {
      if (q.pageKey && !pageKeys.has(q.pageKey)) {
        problems.push(`"${q.label}" is on a page that is not in this form.`);
      }
    }
    if (parsed.data.pages.length > 0) {
      const empty = parsed.data.pages.filter(
        (p) => !parsed.data.questions.some((q) => q.pageKey === p.key),
      );
      if (empty.length === parsed.data.pages.length) {
        problems.push('Every page is empty. Remove the pages or add a question to one.');
      }
    }

    if (problems.length > 0) {
      res.status(422).json({ error: 'validation_failed', message: problems.join(' '), details: problems });
      return;
    }

    const versionId = await saveDraft({
      formTemplateId: id,
      questions: parsed.data.questions,
      pages: parsed.data.pages,
      actor: req.user!.email,
    });

    res.status(201).json({ formTemplateVersionId: versionId });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/versions/{versionId}:
 *   get:
 *     tags: [Forms]
 *     summary: One version with its questions
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Version }
 *       404: { description: Not found }
 */
formsRouter.get('/:id/versions/:versionId', requireAuth, async (req, res, next) => {
  try {
    const versionId = Number(req.params.versionId);
    if (!Number.isInteger(versionId)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }

    const version = await getVersion(versionId);
    if (!version) {
      res.status(404).json({ error: 'not_found', message: 'Version not found' });
      return;
    }
    res.json(version);
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/versions/{versionId}/publish:
 *   post:
 *     tags: [Forms]
 *     summary: Publish a draft version
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       204: { description: Published }
 */
formsRouter.post(
  '/:id/versions/:versionId/publish',
  requireAuth,
  requireRole(...PUBLISH_ROLES),
  async (req, res, next) => {
    try {
      const versionId = Number(req.params.versionId);
      if (!Number.isInteger(versionId)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
        return;
      }

      const version = await getVersion(versionId);
      if (!version) {
        res.status(404).json({ error: 'not_found', message: 'Version not found' });
        return;
      }
      if (version.publishedAt) {
        res.status(409).json({ error: 'conflict', message: 'This version is already published.' });
        return;
      }

      await publishVersion(versionId, req.user!.email);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @openapi
 * /api/forms/answers/registration/{registrationId}:
 *   get:
 *     tags: [Forms]
 *     summary: Custom answers for one registration
 *     description: >
 *       Name/value pairs for the questions this registrant answered, in the
 *       order they appeared on the form. Agency answers are resolved to the
 *       school name.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Answers }
 */
formsRouter.get('/answers/registration/:registrationId', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.registrationId);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }
    res.json(await answersForRegistration(id));
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/answers/workshop/{workshopId}:
 *   get:
 *     tags: [Forms]
 *     summary: Custom answers for a workshop's registrants
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Answers grouped by registration }
 */
formsRouter.get('/answers/workshop/:workshopId', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.workshopId);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }
    res.json({ data: await answersForWorkshop(id) });
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/answers/participant/{participantId}:
 *   get:
 *     tags: [Forms]
 *     summary: Custom answers for one participant, grouped by workshop
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Answers grouped by registration }
 */
formsRouter.get('/answers/participant/:participantId', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.participantId);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid id' });
      return;
    }
    res.json({ data: await answersForParticipant(id) });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/*  Header image                                                       */
/* ------------------------------------------------------------------ */

/** Header image state for the editor: whether there is one, and its alt text. */
async function headerState(formTemplateId: number) {
  const r = await query<{
    HeaderAssetID: number | null;
    HeaderAltText: string | null;
    IntroText: string | null;
  }>(
    `SELECT HeaderAssetID, HeaderAltText, IntroText
       FROM core.FormTemplate WHERE FormTemplateID = @id`,
    { id: { type: sql.Int, value: formTemplateId } },
  );
  const row = r.recordset[0];
  if (!row) return null;
  return {
    hasHeaderImage: row.HeaderAssetID !== null,
    headerAltText: row.HeaderAltText,
    /** Authenticated bytes for the editor and the preview. */
    headerImageUrl: row.HeaderAssetID === null ? null : `/api/forms/${formTemplateId}/header/image`,
    introText: row.IntroText,
  };
}

/**
 * @openapi
 * /api/forms/{id}/header:
 *   get:
 *     tags: [Forms]
 *     summary: Header image state for a form template
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Whether the form has a header image and its alt text }
 */
formsRouter.get('/:id/header', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid form id' });
      return;
    }
    const state = await headerState(id);
    if (!state) {
      res.status(404).json({ error: 'not_found', message: 'Form not found' });
      return;
    }
    res.json(state);
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/header:
 *   post:
 *     tags: [Forms]
 *     summary: Upload or replace a form's header image
 *     description: >
 *       PNG, JPEG or WebP only — SVG is refused because the same bytes are
 *       served from our origin on the public page. 2 MB ceiling.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Stored }
 *       422: { description: Unsupported type, too large, or missing alt text }
 */
formsRouter.post('/:id/header', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid form id' });
      return;
    }

    const parsed = z
      .object({
        data: z.string().min(1),
        contentType: z.string().min(1),
        fileName: z.string().max(260).optional(),
        altText: z.string().trim().min(1, 'Alt text is required').max(200),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(422).json({
        error: 'validation_failed',
        message: parsed.error.issues[0]?.message ?? 'Image data is required',
      });
      return;
    }

    const decoded = decodeHeaderImage(parsed.data);
    if ('error' in decoded) {
      res.status(422).json({ error: 'validation_failed', message: decoded.error });
      return;
    }

    const assetId = await storeHeaderImage(decoded, req.user?.email ?? null);

    const updated = await query(
      `UPDATE core.FormTemplate
          SET HeaderAssetID = @asset, HeaderAltText = @alt,
              UpdatedBy = @by, UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.FormTemplateID
        WHERE FormTemplateID = @id`,
      {
        asset: { type: sql.Int, value: assetId },
        alt: { type: sql.NVarChar(200), value: parsed.data.altText },
        by: { type: sql.NVarChar(200), value: req.user?.email ?? null },
        id: { type: sql.Int, value: id },
      },
    );

    if (updated.recordset.length === 0) {
      res.status(404).json({ error: 'not_found', message: 'Form not found' });
      return;
    }

    res.json(await headerState(id));
  } catch (err) {
    next(err);
  }
});

/**
 * @openapi
 * /api/forms/{id}/header:
 *   delete:
 *     tags: [Forms]
 *     summary: Remove a form's header image
 *     description: >
 *       Falls back to the standard lockup. The asset row is left in place —
 *       another form may be using the same bytes.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Removed }
 */
formsRouter.delete('/:id/header', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid form id' });
      return;
    }

    const updated = await query(
      `UPDATE core.FormTemplate
          SET HeaderAssetID = NULL, HeaderAltText = NULL,
              UpdatedBy = @by, UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.FormTemplateID
        WHERE FormTemplateID = @id`,
      {
        by: { type: sql.NVarChar(200), value: req.user?.email ?? null },
        id: { type: sql.Int, value: id },
      },
    );

    if (updated.recordset.length === 0) {
      res.status(404).json({ error: 'not_found', message: 'Form not found' });
      return;
    }

    res.json(await headerState(id));
  } catch (err) {
    next(err);
  }
});

/** The image bytes, for the editor and the preview. Any signed-in staff role. */
formsRouter.get('/:id/header/image', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).end();
      return;
    }
    const image = await loadHeaderImage(id);
    if (!image) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(image.content);
  } catch (err) {
    next(err);
  }
});

/**
 * Lets a token arrive as `?token=`, but only on the preview route.
 *
 * The preview opens in its own tab, and a top-level navigation cannot set an
 * Authorization header. The token is the same one the app already holds; it
 * is promoted to the header form so `requireAuth` stays the single place that
 * validates it. Scoped to this one read-only route — never to the whole
 * router, which also handles writes.
 */
function allowPreviewToken(req: express.Request, _res: express.Response, next: express.NextFunction) {
  if (!req.headers.authorization && typeof req.query.token === 'string' && req.query.token) {
    req.headers.authorization = `Bearer ${req.query.token}`;
  }
  next();
}

/** The workshop block of the public payload, as the public page renders it. */
type PreviewWorkshop = {
  title: string | null;
  code: string | null;
  startDate: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  room: number | null;
  location: string | null;
  cost: number | null;
  credit: string | null;
  ceus: number | null;
  /** How the workshop is delivered; null when staff have not set one. */
  deliveryType: string | null;
};

/** Used only when the calendar has nothing to stand in with. */
const EMPTY_PREVIEW_WORKSHOP: PreviewWorkshop = {
  title: null,
  code: null,
  startDate: null,
  endDate: null,
  startTime: null,
  endTime: null,
  room: null,
  location: null,
  cost: null,
  credit: null,
  ceus: null,
  deliveryType: null,
};

/** The columns every preview workshop query returns, in the public shape. */
type PreviewWorkshopRow = {
  WorkshopName: string | null;
  WorkshopCode: string | null;
  StartDate: Date | null;
  EndDate: Date | null;
  StartTime: string | null;
  EndTime: string | null;
  Room: number | null;
  Cost1: number | null;
  CreditPossible: string | null;
  SessionCeus: number | null;
  AgencyName: string | null;
  DeliveryType: string | null;
};

const PREVIEW_WORKSHOP_COLUMNS = `
  w.WorkshopCode, n.WorkshopName, w.StartDate, w.EndDate,
  CONVERT(NVARCHAR(5), w.StartTime, 108) AS StartTime,
  CONVERT(NVARCHAR(5), w.EndTime, 108)   AS EndTime,
  w.Room, w.Cost1, w.CreditPossible, w.SessionCeus, w.DeliveryType, a.AgencyName`;

const PREVIEW_WORKSHOP_JOINS = `
  FROM core.Workshop w
  LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
  LEFT JOIN core.Agency a ON a.AgencyID = w.AgencyID`;

function toPreviewWorkshop(row: PreviewWorkshopRow): PreviewWorkshop {
  return {
    title: row.WorkshopName,
    code: row.WorkshopCode,
    startDate: row.StartDate?.toISOString().slice(0, 10) ?? null,
    endDate: row.EndDate?.toISOString().slice(0, 10) ?? null,
    startTime: row.StartTime,
    endTime: row.EndTime,
    room: row.Room,
    location: row.AgencyName,
    cost: row.Cost1,
    credit: row.CreditPossible,
    ceus: row.SessionCeus === null ? null : Math.round(row.SessionCeus * 100) / 100,
    deliveryType: row.DeliveryType,
  };
}

/**
 * The workshop this form is published against, via a live registration link.
 *
 * A link pins a form version, so the form is matched through its versions.
 * Links with no workshop (a standalone training request) are skipped — they
 * have nothing to describe.
 */
async function workshopForPreview(formTemplateId: number): Promise<PreviewWorkshop | null> {
  const r = await query<PreviewWorkshopRow>(
    `SELECT TOP 1 ${PREVIEW_WORKSHOP_COLUMNS}
       ${PREVIEW_WORKSHOP_JOINS}
       JOIN core.WorkshopRegistrationLink l ON l.WorkshopID = w.WorkshopID
       JOIN core.FormTemplateVersion v ON v.FormTemplateVersionID = l.FormTemplateVersionID
      WHERE v.FormTemplateID = @id
        AND l.IsActive = 1 AND l.RevokedAt IS NULL
      ORDER BY l.RegistrationLinkID DESC`,
    { id: { type: sql.Int, value: formTemplateId } },
  );
  const row = r.recordset[0];
  return row ? toPreviewWorkshop(row) : null;
}

/**
 * A stand-in workshop for a form that has no live link yet.
 *
 * The next workshop open for registration is the closest honest stand-in: it
 * is real, current, and shows every detail line the public page can print.
 * Falls back to the next scheduled workshop so the card is never empty while
 * the calendar has something on it.
 */
async function sampleWorkshopForPreview(): Promise<PreviewWorkshop | null> {
  const r = await query<PreviewWorkshopRow>(
    `SELECT TOP 1 ${PREVIEW_WORKSHOP_COLUMNS}
       ${PREVIEW_WORKSHOP_JOINS}
      WHERE w.StartDate >= CAST(SYSUTCDATETIME() AS DATE)
        AND w.IsCancelled = 0 AND w.IsClosed = 0
      ORDER BY w.IsRegistrationOpen DESC, w.StartDate, w.WorkshopID`,
  );
  const row = r.recordset[0];
  return row ? toPreviewWorkshop(row) : null;
}

/**
 * @openapi
 * /api/forms/{id}/preview:
 *   get:
 *     tags: [Forms]
 *     summary: The public page's payload for a form version, for staff preview
 *     description: >
 *       Same shape the public link endpoint returns, but for any version —
 *       draft included — with the link state forced to open. Never writes.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: version, schema: { type: integer }, description: Omit for the newest version }
 *       - { in: query, name: token, schema: { type: string }, description: Accepted in place of the bearer header — see the note on the route }
 *     responses:
 *       200: { description: Preview payload }
 *       404: { description: Form or version not found }
 */
formsRouter.get(
  '/:id/preview',
  allowPreviewToken,
  requireAuth,
  requireRole(...EDIT_ROLES),
  async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'bad_request', message: 'Invalid form id' });
      return;
    }

    const template = await query<{ FormTemplateID: number; Name: string; Kind: FormTemplateKind }>(
      `SELECT FormTemplateID, Name, Kind FROM core.FormTemplate WHERE FormTemplateID = @id`,
      { id: { type: sql.Int, value: id } },
    );
    const tpl = template.recordset[0];
    if (!tpl) {
      res.status(404).json({ error: 'not_found', message: 'Form not found' });
      return;
    }

    let versionId: number | null = null;
    if (req.query.version !== undefined) {
      const requested = Number(req.query.version);
      if (!Number.isInteger(requested)) {
        res.status(400).json({ error: 'bad_request', message: 'Invalid version id' });
        return;
      }
      const owned = await query<{ FormTemplateVersionID: number }>(
        `SELECT FormTemplateVersionID FROM core.FormTemplateVersion
          WHERE FormTemplateVersionID = @v AND FormTemplateID = @id`,
        {
          v: { type: sql.Int, value: requested },
          id: { type: sql.Int, value: id },
        },
      );
      // A version from another template is a 404, never a fallback: a crafted
      // id must not preview somebody else's draft.
      if (owned.recordset.length === 0) {
        res.status(404).json({ error: 'not_found', message: 'Version not found' });
        return;
      }
      versionId = requested;
    } else {
      const newest = await query<{ FormTemplateVersionID: number }>(
        `SELECT TOP 1 FormTemplateVersionID FROM core.FormTemplateVersion
          WHERE FormTemplateID = @id ORDER BY VersionNumber DESC`,
        { id: { type: sql.Int, value: id } },
      );
      versionId = newest.recordset[0]?.FormTemplateVersionID ?? null;
    }

    const version = versionId === null ? null : await getVersion(versionId);
    const header = await headerState(id);

    /**
     * A form template is not tied to a workshop — a link is — so the preview
     * borrows the workshop from a live link that uses this form. That is the
     * workshop a family would actually see, and it keeps the preview's header
     * card matching the live page instead of printing a bare "Workshop —".
     * With no such link, it falls back to the next workshop on the calendar.
     */
    const linked = await workshopForPreview(id);
    const workshop = linked ?? (await sampleWorkshopForPreview());

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      state: 'open',
      kind: tpl.Kind,
      seatsRemaining: null,
      form: version,
      sessions: [],
      opensAt: null,
      redirectToPayment: false,
      paymentUrl: null,
      headerImageUrl: header?.hasHeaderImage ? header.headerImageUrl : null,
      headerAltText: header?.headerAltText ?? null,
      introText: header?.introText ?? null,
      preview: {
        formName: tpl.Name,
        versionNumber: version?.versionNumber ?? null,
        isPublished: version?.publishedAt !== null && version?.publishedAt !== undefined,
      },
      workshop: workshop ?? EMPTY_PREVIEW_WORKSHOP,
      workshopSample: linked === null && workshop !== null,
    });
  } catch (err) {
    next(err);
  }
  },
);
