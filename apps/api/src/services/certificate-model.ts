import { query, sql } from '../db.js';
import {
  DEFAULT_VISIBLE_FIELDS,
  type CertificateFieldVisibility,
  type CertificateModel,
} from './certificate-template.js';
import { pickTemplate } from './certificate-templates.js';

/**
 * Builds the certificate model for one participant.
 *
 * Shared by the Certificates screen (preview and PDF) and the Folder builder's
 * CEU sheet, so a CEU printed in a folder is the same document the
 * Certificates screen issues — same template, same fields, same data.
 */

/**
 * Legacy field keys used by the ETL seed, mapped to the canonical names.
 * `["...","school","participantFlags"]` and `{agency, roleFlags}` mean the
 * same thing; accepting both avoids a data migration for a cosmetic rename.
 */
const FIELD_ALIASES: Record<string, keyof CertificateFieldVisibility> = {
  school: 'agency',
  participantFlags: 'roleFlags',
};

/**
 * `VisibleFields` is stored as a JSON **array** of field keys (the ETL seeded
 * it that way, and it is the more compact form). Older rows may also be an
 * object of booleans, so accept both and normalise to the object shape the
 * template renderer expects.
 */
export function parseVisibleFields(raw: string | null): CertificateFieldVisibility {
  if (!raw) return { ...DEFAULT_VISIBLE_FIELDS };
  try {
    const parsed: unknown = JSON.parse(raw);

    if (Array.isArray(parsed)) {
      const enabled = new Set(parsed.map((k) => FIELD_ALIASES[String(k)] ?? String(k)));
      const out = { ...DEFAULT_VISIBLE_FIELDS };
      for (const key of Object.keys(out) as (keyof CertificateFieldVisibility)[]) {
        out[key] = enabled.has(key);
      }
      return out;
    }

    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const out = { ...DEFAULT_VISIBLE_FIELDS };
      for (const [rawKey, value] of Object.entries(obj)) {
        const key = (FIELD_ALIASES[rawKey] ?? rawKey) as keyof CertificateFieldVisibility;
        if (key in out && typeof value === 'boolean') out[key] = value;
      }
      return out;
    }
  } catch {
    // fall through to defaults
  }
  return { ...DEFAULT_VISIBLE_FIELDS };
}

export function toDataUri(content: Buffer, contentType: string): string {
  return `data:${contentType};base64,${content.toString('base64')}`;
}

export async function loadAssetDataUri(assetId: number | null): Promise<string | null> {
  if (!assetId) return null;
  const r = await query<{ Content: Buffer; ContentType: string }>(
    `SELECT Content, ContentType FROM core.CertificateAsset WHERE CertificateAssetID = @id`,
    { id: { type: sql.Int, value: assetId } },
  );
  const row = r.recordset[0];
  return row ? toDataUri(row.Content, row.ContentType) : null;
}

/**
 * Builds the certificate model for one participant, or null when the
 * participant is not eligible for that year and type.
 */
export async function buildCertificateModel(
  participantId: number,
  schoolYearId: number,
  type: 'CEU' | 'CHC',
  templateId?: number | null,
): Promise<CertificateModel | null> {
  const elig = await query<Record<string, unknown>>(
    `SELECT e.*, sy.SchoolYear
       FROM core.vw_CertificateEligible e
       JOIN ref.SchoolYear sy ON sy.SchoolYearID = e.SchoolYearID
      WHERE e.ParticipantID = @pid AND e.SchoolYearID = @sy`,
    { pid: { type: sql.Int, value: participantId }, sy: { type: sql.Int, value: schoolYearId } },
  );
  const e = elig.recordset[0];
  if (!e) return null;

  // Several templates may exist per year and type. All candidates are fetched
  // and pickTemplate decides, so the "explicit id wins, otherwise the oldest"
  // rule lives in one tested place rather than being restated in SQL.
  const tpl = await query<{ CertificateTemplateID: number }>(
    `SELECT * FROM core.CertificateTemplate
      WHERE SchoolYearID = @sy AND CertificateType = @type
      ORDER BY CertificateTemplateID`,
    { sy: { type: sql.Int, value: schoolYearId }, type: { type: sql.NVarChar(10), value: type } },
  );
  const t = pickTemplate(tpl.recordset, templateId ?? null) as Record<string, unknown> | null;
  if (!t) return null;

  const ovr = await query<Record<string, unknown>>(
    `SELECT * FROM core.CertificateOverride
      WHERE ParticipantID = @pid AND SchoolYearID = @sy AND CertificateType = @type`,
    {
      pid: { type: sql.Int, value: participantId },
      sy: { type: sql.Int, value: schoolYearId },
      type: { type: sql.NVarChar(10), value: type },
    },
  );
  const o = ovr.recordset[0];

  const workshops = await query<{ title: string | null; date: string | null; hours: number | null }>(
    `SELECT n.WorkshopName AS title,
            CONVERT(varchar(10), w.StartDate, 23) AS date,
            w.SessionHours AS hours
       FROM core.Registration r
       JOIN core.Workshop w ON w.WorkshopID = r.WorkshopID
       LEFT JOIN core.WorkshopName n ON n.WorkshopNameID = w.WorkshopNameID
      WHERE r.ParticipantID = @pid
        AND w.SchoolYearID = @sy
        AND r.Attended = 1 AND r.IsCancelled = 0 AND r.IsLate = 0
        AND w.WorkshopCode LIKE 't%'
      ORDER BY w.StartDate`,
    { pid: { type: sql.Int, value: participantId }, sy: { type: sql.Int, value: schoolYearId } },
  );

  const name = [e.FirstName, e.MiddleName, e.LastName]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    template: {
      title: (t.Title as string) ?? 'Certificate of Credit',
      subtitle: (t.Subtitle as string) ?? '',
      programDirectorName: (t.ProgramDirectorName as string) ?? null,
      programDirectorTitle: (t.ProgramDirectorTitle as string) ?? null,
      approvingDirectorName: (t.ApprovingDirectorName as string) ?? null,
      approvingDirectorTitle: (t.ApprovingDirectorTitle as string) ?? null,
      creditUnitLabel: (t.CreditUnitLabel as string) ?? 'Unit(s) of Renewal Credit',
      footerText: (t.FooterText as string) ?? null,
      visibleFields: parseVisibleFields(t.VisibleFields as string | null),
      layout: ((t.Layout as string) === 'landscape' ? 'landscape' : 'portrait') as
        | 'portrait'
        | 'landscape',
      logoDataUri: await loadAssetDataUri(t.LogoAssetID as number | null),
      secondaryLogoDataUri: await loadAssetDataUri(t.SecondaryLogoAssetID as number | null),
    },
    participant: {
      fullName: name,
      certificateType: 'Continuing',
      agencyName: (e.AgencyName as string) ?? null,
      schoolYear: (e.SchoolYear as string) ?? '',
      totalHours: Number(e.TotalHours ?? 0),
      totalCeus: Number(e.TotalCeus ?? 0),
      firstDate: e.FirstDate ? (e.FirstDate as Date).toISOString().slice(0, 10) : null,
      lastDate: e.LastDate ? (e.LastDate as Date).toISOString().slice(0, 10) : null,
      workshops: workshops.recordset.map((w) => ({
        title: w.title ?? 'Workshop',
        date: w.date,
        hours: w.hours === null ? null : Number(w.hours),
      })),
    },
    override: o
      ? {
          customText: (o.CustomText as string) ?? null,
          customTextLabel: (o.CustomTextLabel as string) ?? null,
          imageDataUri: await loadAssetDataUri(o.ImageAssetID as number | null),
          imageAltText: (o.ImageAltText as string) ?? null,
          imagePlacement: (o.ImagePlacement as 'header' | 'body' | 'footer' | null) ?? null,
        }
      : null,
    generatedOn: new Date().toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }),
  };
}
