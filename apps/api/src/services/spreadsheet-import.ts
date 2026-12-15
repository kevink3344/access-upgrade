/**
 * Reading a Google Sheet (or a pasted CSV) into rows for the training request
 * importer.
 *
 * Kept free of database and HTTP access so the CSV parsing, link parsing and
 * value coercion can be unit-tested without a network or a SQL server.
 */

/** A Google Sheets link decomposed into the parts the export URL needs. */
export type SheetLink = { spreadsheetId: string; gid: string | null };

/**
 * Accepts the link shapes staff actually paste: the normal `/edit#gid=...`
 * form, a published `/d/e/2PACX-...` link, a CSV export link, or a bare id.
 * Returns null when nothing usable is in the text.
 */
export function parseSheetLink(input: string): SheetLink | null {
  const text = input.trim();
  if (!text) return null;

  // A bare spreadsheet id.
  if (/^[a-zA-Z0-9_-]{20,}$/.test(text)) return { spreadsheetId: text, gid: null };

  const idMatch = text.match(/\/spreadsheets\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/);
  if (!idMatch) return null;

  const gidMatch = text.match(/[?#&]gid=(\d+)/);
  return { spreadsheetId: idMatch[1]!, gid: gidMatch ? gidMatch[1]! : null };
}

/** The CSV export URL for a sheet. The gid selects the tab; absent means the first. */
export function sheetCsvUrl(link: SheetLink): string {
  const base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(link.spreadsheetId)}/gviz/tq?tqx=out:csv`;
  return link.gid ? `${base}&gid=${encodeURIComponent(link.gid)}` : base;
}

/**
 * RFC 4180 CSV parser: quoted fields, doubled quotes, CRLF or LF, and newlines
 * inside quotes. Google's CSV export follows this format.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  // Strip a UTF-8 BOM if present.
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  // A trailing newline leaves an empty row; only keep a final field if there is one.
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/** The fields a training request can be imported into, in the order the UI lists them. */
export const IMPORT_FIELDS = [
  'agencyName',
  'requestDate',
  'requestedBy',
  'requestPhone',
  'requestExt',
  'requestEmail',
  'description',
  'participantCount',
  'invoiceNum',
  'invoiceDate',
  'dueDate',
  'amtDue',
  'isActive',
] as const;

export type ImportField = (typeof IMPORT_FIELDS)[number];

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  agencyName: 'Agency',
  requestDate: 'Request date',
  requestedBy: 'Requested by',
  requestPhone: 'Phone',
  requestExt: 'Extension',
  requestEmail: 'Email',
  description: 'Description',
  participantCount: 'Participants',
  invoiceNum: 'Invoice number',
  invoiceDate: 'Invoice date',
  dueDate: 'Due date',
  amtDue: 'Amount due',
  isActive: 'Active',
};

/**
 * Guesses a column for each field from its header text. Only a starting
 * point — staff confirm or change every mapping in the preview.
 */
const HEADER_HINTS: Record<ImportField, RegExp> = {
  agencyName: /agency|school|organization|organisation|site name|district/i,
  requestDate: /request.*date|date.*request|date received|submitted/i,
  requestedBy: /requested by|contact/i,
  requestPhone: /phone|telephone|tel\b/i,
  requestExt: /ext/i,
  requestEmail: /e-?mail/i,
  description: /descr|topic|details|workshop|training/i,
  participantCount: /participant|attendee|number of|#|students/i,
  invoiceNum: /invoice.*(num|#)|invoice\b/i,
  invoiceDate: /invoice.*date/i,
  dueDate: /^\s*due\b/i,
  amtDue: /amount|amt|total|cost|price/i,
  isActive: /active|status/i,
};

export function guessMapping(headers: string[]): Partial<Record<ImportField, number>> {
  const mapping: Partial<Record<ImportField, number>> = {};
  const taken = new Set<number>();

  for (const field of IMPORT_FIELDS) {
    const hint = HEADER_HINTS[field];
    const idx = headers.findIndex((h, i) => !taken.has(i) && hint.test(h.trim()));
    if (idx >= 0) {
      mapping[field] = idx;
      taken.add(idx);
    }
  }
  return mapping;
}

/** A raw imported row as it travels between the preview and the commit. */
export type ImportedRequest = {
  agencyName: string | null;
  requestDate: string | null;
  requestedBy: string | null;
  requestPhone: string | null;
  requestExt: number | null;
  requestEmail: string | null;
  description: string | null;
  participantCount: string | null;
  invoiceNum: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  amtDue: number | null;
  isActive: boolean;
};

function clean(v: string | undefined): string | null {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * Normalises a date cell to YYYY-MM-DD. Understands ISO dates, US slash dates
 * (M/D/YYYY), and the `Date(2024,0,15)` form Google's CSV export uses for
 * typed date cells. Returns null when the value is not a date it can trust.
 */
export function parseDateValue(raw: string | undefined): string | null {
  const t = clean(raw);
  if (!t) return null;

  let y: number, m: number, d: number;

  const iso = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  const us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  const gviz = t.match(/^Date\((\d{4}),\s*(\d{1,2}),\s*(\d{1,2})/);

  if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  } else if (us) {
    m = Number(us[1]);
    d = Number(us[2]);
    y = Number(us[3]);
    if (y < 100) y += 2000;
  } else if (gviz) {
    y = Number(gviz[1]);
    m = Number(gviz[2]) + 1;
    d = Number(gviz[3]);
  } else {
    const parsed = new Date(t);
    if (Number.isNaN(parsed.getTime())) return null;
    y = parsed.getFullYear();
    m = parsed.getMonth() + 1;
    d = parsed.getDate();
  }

  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;

  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Parses a currency or plain number cell ("$1,250.00") into a number. */
export function parseMoneyValue(raw: string | undefined): number | null {
  const t = clean(raw);
  if (!t) return null;
  const n = Number(t.replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Parses an integer cell, tolerating "3.0" from a spreadsheet. */
export function parseIntegerValue(raw: string | undefined): number | null {
  const t = clean(raw);
  if (!t) return null;
  const n = Number(t.replace(/,/g, ''));
  return Number.isInteger(n) ? n : null;
}

/** Interprets a cell as a yes/no for IsActive; blank defaults to active. */
export function parseBooleanValue(raw: string | undefined): boolean {
  const t = clean(raw)?.toLowerCase();
  if (!t) return true;
  return !['no', 'false', '0', 'n', 'inactive', 'closed'].includes(t);
}

/**
 * Applies a column mapping to one row of cells. A field mapped to a column
 * whose cell is blank becomes null rather than an error — spreadsheets are
 * sparse, and the request columns are nullable.
 */
export function mapRow(
  cells: string[],
  mapping: Partial<Record<ImportField, number>>,
): ImportedRequest {
  const cell = (f: ImportField): string | undefined => {
    const idx = mapping[f];
    return idx === undefined ? undefined : cells[idx];
  };

  return {
    agencyName: clean(cell('agencyName')),
    requestDate: parseDateValue(cell('requestDate')),
    requestedBy: clean(cell('requestedBy')),
    requestPhone: clean(cell('requestPhone')),
    requestExt: parseIntegerValue(cell('requestExt')),
    requestEmail: clean(cell('requestEmail')),
    description: clean(cell('description')),
    participantCount: clean(cell('participantCount')),
    invoiceNum: clean(cell('invoiceNum')),
    invoiceDate: parseDateValue(cell('invoiceDate')),
    dueDate: parseDateValue(cell('dueDate')),
    amtDue: parseMoneyValue(cell('amtDue')),
    isActive: parseBooleanValue(cell('isActive')),
  };
}

/** A row that has nothing in any mapped column is a blank spreadsheet row, not a request. */
export function isBlankRow(cells: string[]): boolean {
  return cells.every((c) => (c ?? '').trim() === '');
}

/** Problems that would make a row impossible to import, keyed by field. */
export function validateImportedRequest(r: ImportedRequest): { field: ImportField; message: string }[] {
  const issues: { field: ImportField; message: string }[] = [];

  if (!r.requestedBy && !r.agencyName && !r.description) {
    issues.push({ field: 'requestedBy', message: 'Row needs at least an agency, contact or description' });
  }
  if (r.requestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.requestEmail)) {
    issues.push({ field: 'requestEmail', message: 'Enter a valid email' });
  }
  if (r.requestedBy && r.requestedBy.length > 100) {
    issues.push({ field: 'requestedBy', message: 'Requested by is limited to 100 characters' });
  }
  if (r.requestPhone && r.requestPhone.length > 14) {
    issues.push({ field: 'requestPhone', message: 'Phone is limited to 14 characters' });
  }
  if (r.requestEmail && r.requestEmail.length > 100) {
    issues.push({ field: 'requestEmail', message: 'Email is limited to 100 characters' });
  }
  if (r.invoiceNum && r.invoiceNum.length > 10) {
    issues.push({ field: 'invoiceNum', message: 'Invoice number is limited to 10 characters' });
  }
  if (r.participantCount && r.participantCount.length > 255) {
    issues.push({ field: 'participantCount', message: 'Participants is limited to 255 characters' });
  }
  if (r.agencyName && r.agencyName.length > 250) {
    issues.push({ field: 'agencyName', message: 'Agency name is limited to 250 characters' });
  }

  return issues;
}
