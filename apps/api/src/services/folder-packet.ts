import type {
  PacketDetail,
  PacketPrintSetup,
  PacketRosterRow,
  PacketSectionKind,
  PacketWorkshop,
} from '@pe/shared';

/**
 * A workshop folder packet, rendered as HTML.
 *
 * One template backs both the on-screen preview and the PDF, for the same
 * reason the certificate does: what staff approve on screen has to be what
 * prints. The preview embeds this document in an iframe, the PDF hands it to
 * Chromium — neither can diverge.
 *
 * Page structure is expressed with CSS `@page` and explicit page breaks
 * rather than by measuring content in JavaScript. A packet is a stack of
 * fixed sheets (a sign-in sheet, a CEU certificate per participant, a
 * participant list, …), so the page count is known before anything is laid
 * out; that is what lets the contents list print "p. 1–2" and the footer
 * print "Page 1 of 13" honestly.
 */

/** Every section, in the order a folder is assembled. */
export const SECTION_ORDER: PacketSectionKind[] = [
  'sign-in',
  'ceu',
  'participant-list',
  'eval-teacher',
  'eval-parent',
  'codification',
];

export const SECTION_LABELS: Record<PacketSectionKind, string> = {
  'sign-in': 'Sign-in sheet',
  ceu: 'CEU certificate',
  'participant-list': 'Participant list',
  'eval-teacher': 'Evaluation — teacher',
  'eval-parent': 'Evaluation — parent',
  codification: 'Codification sheet',
};

export const DEFAULT_PRINT_SETUP: PacketPrintSetup = {
  paper: 'Letter',
  orientation: 'Portrait',
  margin: 0.5,
  copies: 2,
};

export function isPacketSectionKind(value: string): value is PacketSectionKind {
  return (SECTION_ORDER as string[]).includes(value);
}

/**
 * How many sheets a section occupies, given the roster size.
 *
 * The sign-in sheet and participant list are the only sections whose length
 * depends on data: 15 rows fit a portrait page at this type size, so 38
 * participants print as 3 pages. The CEU certificate is one page per
 * participant (a certificate is handed to each person). The rest are single
 * sheets by design — a two-page sign-in sheet would be awkward to use on a
 * clipboard.
 */
const ROSTER_ROWS_PER_PAGE = 15;

function rosterPages(participantCount: number): number {
  if (participantCount === 0) return 1;
  return Math.ceil(participantCount / ROSTER_ROWS_PER_PAGE);
}

/** Pages each section occupies. */
export function sectionPageCount(kind: PacketSectionKind, participantCount: number): number {
  if (kind === 'sign-in') return rosterPages(participantCount);
  if (kind === 'participant-list') return rosterPages(participantCount);
  // One certificate per participant; a workshop with nobody registered still
  // gets one page (a note saying so) rather than zero, so the contents list
  // never skips a section.
  if (kind === 'ceu') return Math.max(1, participantCount);
  return 1;
}

/**
 * Builds the section list with page numbers, so the contents panel and the
 * printed footer are derived from the same arithmetic.
 */
export function buildSections(
  kinds: PacketSectionKind[],
  detail: { participantCount: number; rosterEmpty: boolean; hasNotes: boolean },
): PacketDetail['sections'] {
  let page = 1;
  return kinds.map((kind) => {
    const pages = sectionPageCount(kind, detail.participantCount);
    const section = {
      kind,
      label: SECTION_LABELS[kind],
      startPage: page,
      endPage: page + pages - 1,
      filled: true,
      note: null as string | null,
    };

    if (kind === 'sign-in' && detail.rosterEmpty) {
      section.filled = false;
      section.note = 'No participants registered yet';
    }
    if (kind === 'participant-list' && detail.rosterEmpty) {
      section.filled = false;
      section.note = 'No participants registered yet';
    }
    if (kind === 'ceu' && detail.rosterEmpty) {
      section.filled = false;
      section.note = 'No participants registered yet';
    }

    page += pages;
    return section;
  });
}

/* ------------------------------------------------------------------ */
/*  Formatting helpers                                                 */
/* ------------------------------------------------------------------ */

function esc(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** "8:50 AM- 10:50 AM" from the database reads badly; normalise the spacing. */
function tidyTime(text: string | null): string | null {
  if (!text) return null;
  return text.replace(/\s*-\s*/g, ' – ').replace(/\s+/g, ' ').trim();
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/* ------------------------------------------------------------------ */
/*  Section renderers                                                  */
/* ------------------------------------------------------------------ */

function headerHtml(workshop: PacketWorkshop): string {
  return `
    <header class="pk-head">
      <div class="pk-brand">
        <div class="pk-brand-name">Project Enlightenment</div>
        <div class="pk-brand-sub">Wake County Public School System</div>
      </div>
      <div class="pk-code">
        <div class="pk-code-value">${esc(workshop.workshopCode ?? '—')}</div>
        <div class="pk-code-year">SY ${esc(workshop.schoolYear ?? '')}</div>
      </div>
    </header>`;
}

function titleBlock(workshop: PacketWorkshop): string {
  const meta = [workshop.dateText, workshop.timeText, workshop.room ? `Room ${workshop.room}` : null]
    .filter(Boolean)
    .join(' · ');
  const presenters = workshop.presenterNames.length
    ? `Presenter: ${workshop.presenterNames.join(', ')}`
    : '';
  return `
    <h1 class="pk-title">${esc(workshop.workshopName)}</h1>
    <p class="pk-meta">${esc([meta, presenters].filter(Boolean).join(' · '))}</p>`;
}

/**
 * Sign-in sheet: one line per participant, with a signature column. This is
 * the sheet staff put on the table at the door.
 */
function signInSheet(
  workshop: PacketWorkshop,
  rows: PacketRosterRow[],
  pageIndex: number,
  pageTotal: number,
): string {
  const body = rows
    .map(
      (r) => `
      <tr>
        <td class="c-num">${r.index}</td>
        <td>${esc(r.name)}</td>
        <td>${esc(r.agency ?? '—')}</td>
        <td class="c-sign"></td>
      </tr>`,
    )
    .join('');

  return `
    <section class="pk-page">
      ${headerHtml(workshop)}
      ${titleBlock(workshop)}
      <p class="pk-note">Sign in on arrival. One line per participant.</p>
      <table class="pk-table pk-table-attendance">
        <thead>
          <tr><th class="c-num">#</th><th>Participant</th><th>Agency</th><th class="c-sign">Signature</th></tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
      ${footerHtml(workshop, 'Sign-in sheet', pageIndex, pageTotal)}
    </section>`;
}

/**
 * Participant list: name, agency and email, for the folder's record.
 */
function participantListSheet(
  workshop: PacketWorkshop,
  rows: PacketRosterRow[],
  pageIndex: number,
  pageTotal: number,
): string {
  const body = rows
    .map(
      (r) => `
      <tr>
        <td class="c-num">${r.index}</td>
        <td>${esc(r.name)}</td>
        <td>${esc(r.agency ?? '—')}</td>
        <td>${esc(r.email ?? '—')}</td>
      </tr>`,
    )
    .join('');

  return `
    <section class="pk-page">
      ${headerHtml(workshop)}
      ${titleBlock(workshop)}
      <table class="pk-table">
        <thead>
          <tr><th class="c-num">#</th><th>Participant</th><th>Agency</th><th>Email</th></tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
      ${footerHtml(workshop, 'Participant list', pageIndex, pageTotal)}
    </section>`;
}

/**
 * The generic questions printed when a workshop has no evaluation catalog.
 *
 * A workshop with no `EvalTypeID`, or an evaluation type whose catalog is
 * empty, still gets a usable sheet rather than a blank one — 86 Community and
 * 13 Parent Module workshops are in exactly that position.
 */
const GENERIC_EVAL_QUESTIONS: Record<'teacher' | 'parent', string[]> = {
  teacher: [
    'How well did this workshop meet the stated objectives?',
    'How useful were the materials and handouts?',
    'How knowledgeable and prepared was the presenter?',
    'How likely are you to use what you learned in your classroom?',
  ],
  parent: [
    'How well did this workshop meet the stated objectives?',
    'How useful were the ideas you took away?',
    'How approachable and well prepared was the presenter?',
    'How likely are you to try what you learned at home?',
  ],
};

/**
 * A blank evaluation sheet.
 *
 * The questions come from `core.EvalQuestion` for the workshop's own
 * evaluation type, so the sheet a participant fills in matches the questions
 * their answers are recorded against. Before this, the sheet printed four
 * generic questions while the database held ten different ones for a Teacher
 * workshop — the two disagreed, and the results could never be matched back
 * to what was actually asked.
 *
 * `questions` is supplied by the caller, which has the database handle; this
 * module stays pure so the same template backs the preview and the PDF.
 */
function evaluationSheet(
  workshop: PacketWorkshop,
  audience: 'teacher' | 'parent',
  hasRoster: boolean,
  questions?: string[],
): string {
  const list =
    questions && questions.length > 0 ? questions : GENERIC_EVAL_QUESTIONS[audience];

  const scale = `
    <div class="pk-scale">
      <span>1 — Not at all</span><span>2</span><span>3</span><span>4</span><span>5 — Very much</span>
    </div>`;

  const body = list
    .map(
      (q, i) => `
      <div class="pk-question">
        <div class="pk-question-text">${i + 1}. ${esc(q)}</div>
        ${scale}
      </div>`,
    )
    .join('');

  return `
    <section class="pk-page">
      ${headerHtml(workshop)}
      ${titleBlock(workshop)}
      <p class="pk-note">
        ${audience === 'teacher' ? 'Teacher' : 'Parent'} evaluation${
          hasRoster ? '' : ' — no participants registered yet'
        }
      </p>
      ${body}
      <div class="pk-question">
        <div class="pk-question-text">${list.length + 1}. What is one thing we could improve?</div>
        <div class="pk-lines">${'<div class="pk-line"></div>'.repeat(3)}</div>
      </div>
      ${footerHtml(workshop, `Evaluation — ${audience}`, 1, 1)}
    </section>`;
}

/**
 * A CEU certificate, one per participant.
 *
 * The certificate is the same document the Certificates screen issues — the
 * same template, the same fields — so a CEU printed in the folder is the
 * document a participant would get from that screen. `html` is the full
 * certificate document for one participant; it is embedded inside the packet
 * as its own page so the packet's page count stays truthful.
 */
function ceuCertificatePage(certificateHtml: string, emptyNote: boolean): string {
  if (emptyNote) {
    return `
      <section class="pk-page">
        <div class="pk-note">No participants registered yet — no CEU certificates to print.</div>
      </section>`;
  }
  return `
    <section class="pk-page pk-page-cert">
      <div class="pk-cert-frame">${certificateHtml}</div>
    </section>`;
}

function codificationSheet(workshop: PacketWorkshop, detail: PacketDetail): string {
  const rows: [string, string][] = [
    ['Workshop code', workshop.workshopCode ?? '—'],
    ['Workshop name', workshop.workshopName],
    ['School year', workshop.schoolYear ?? '—'],
    ['Date', workshop.dateText ?? '—'],
    ['Time', workshop.timeText ?? '—'],
    ['Room', workshop.room ?? '—'],
    ['Presenters', workshop.presenterNames.join(', ') || '—'],
    ['Participants', String(workshop.participantCount)],
    ['Packet pages', String(detail.pageCount)],
  ];
  const body = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
  return `
    <section class="pk-page">
      ${headerHtml(workshop)}
      ${titleBlock(workshop)}
      <p class="pk-note">Codification sheet — file with the completed folder.</p>
      <table class="pk-table pk-table-codify"><tbody>${body}</tbody></table>
      <div class="pk-sign">
        <span>Codified by</span><span>Date</span><span>Initials</span>
      </div>
      ${footerHtml(workshop, 'Codification sheet', 1, 1)}
    </section>`;
}

function footerHtml(
  workshop: PacketWorkshop,
  sectionLabel: string,
  pageIndex: number,
  pageTotal: number,
): string {
  const pageText = pageTotal > 1 ? `Page ${pageIndex} of ${pageTotal}` : `Page ${pageIndex}`;
  return `
    <footer class="pk-foot">
      <span>Project Enlightenment · Training Database</span>
      <span>${esc(workshop.workshopCode ?? '')} · ${esc(sectionLabel)} · ${pageText}</span>
    </footer>`;
}

/* ------------------------------------------------------------------ */
/*  Document                                                           */
/* ------------------------------------------------------------------ */

export interface PacketRenderInput {
  detail: PacketDetail;
  sections: PacketSectionKind[];
  /** Workshop notes, for the instructor-notes sheet. */
  notes: string | null;
  /**
   * The workshop's evaluation questions, in catalog order.
   *
   * Supplied by the caller because this module has no database handle. When
   * absent or empty the sheet falls back to the generic questions, so a
   * workshop with no evaluation type still prints a usable sheet.
   */
  evalQuestions?: string[];
  /**
   * CEU certificate HTML per participant, keyed by the roster row's index
   * (1-based). Supplied by the caller, which has the certificate template and
   * the database handle; this module stays pure.
   */
  ceuCertificates?: Map<number, string>;
}

/**
 * The stylesheet.
 *
 * Page size comes from the print setup rather than being hard-coded, because
 * the builder lets staff switch to Legal or Landscape. `@page` is what
 * Chromium honours when printing to PDF; the on-screen preview scales the
 * same sheet with a CSS transform instead of re-flowing it, so the two cannot
 * disagree about where a line falls.
 */
function stylesheet(setup: PacketPrintSetup): string {
  const shortSide = '8.5in';
  const longSide = setup.paper === 'Legal' ? '14in' : '11in';
  const pageWidth = setup.orientation === 'Landscape' ? longSide : shortSide;
  const pageHeight = setup.orientation === 'Landscape' ? shortSide : longSide;

  return `
    @page {
      size: ${pageWidth} ${pageHeight};
      margin: ${setup.margin}in;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: 'Segoe UI', 'Helvetica Neue', Arial, sans-serif;
      color: #262626;
      font-size: 10pt;
      line-height: 1.35;
      background: #fff;
    }
    .pk-page {
      width: ${pageWidth};
      min-height: ${pageHeight};
      padding: ${setup.margin}in;
      position: relative;
      page-break-after: always;
      break-after: page;
      display: flex;
      flex-direction: column;
      background: #fff;
    }
    .pk-page:last-child { page-break-after: auto; break-after: auto; }

    .pk-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #165788;
      padding-bottom: 8px;
    }
    .pk-brand-name { color: #165788; font-size: 13pt; font-weight: 700; }
    .pk-brand-sub { color: #6b7780; font-size: 8pt; }
    .pk-code { text-align: right; }
    .pk-code-value { font-weight: 700; font-size: 11pt; }
    .pk-code-year { color: #6b7780; font-size: 8pt; }

    .pk-title { font-size: 16pt; margin: 16px 0 4px; color: #165788; }
    .pk-meta { margin: 0 0 14px; color: #525252; font-size: 9pt; }
    .pk-note { color: #6b7780; font-size: 9pt; font-style: italic; margin: 0 0 10px; }

    .pk-table { width: 100%; border-collapse: collapse; }
    .pk-table thead th {
      background: #165788;
      color: #fff;
      text-align: left;
      font-size: 8.5pt;
      padding: 5px 6px;
      font-weight: 600;
    }
    .pk-table tbody td {
      padding: 4px 6px;
      border-bottom: 1px solid #eef0f2;
      font-size: 9pt;
      vertical-align: top;
    }
    .pk-table tbody tr:nth-child(even) { background: #fafbfc; }
    .c-num { width: 26px; text-align: right; color: #6b7780; }
    .c-sign { width: 180px; }
    .pk-table-attendance tbody td { height: 26px; }

    .pk-table-codify th {
      background: #eef1f4;
      color: #262626;
      width: 32%;
      text-align: left;
      font-weight: 600;
      font-size: 9pt;
      padding: 6px;
    }
    .pk-table-codify td { padding: 6px; border-bottom: 1px solid #eef0f2; }

    .pk-sign {
      display: flex;
      gap: 28px;
      margin-top: 26px;
      color: #6b7780;
      font-size: 8pt;
    }
    .pk-sign span {
      flex: 1;
      border-top: 1px solid #cfd6dc;
      padding-top: 4px;
    }

    .pk-question { margin-bottom: 16px; }
    .pk-question-text { font-size: 10pt; margin-bottom: 6px; }
    .pk-scale {
      display: flex;
      justify-content: space-between;
      border: 1px solid #cfd6dc;
      padding: 6px 8px;
      font-size: 8pt;
      color: #6b7780;
    }
    .pk-lines { margin-top: 6px; }
    .pk-line { border-bottom: 1px solid #cfd6dc; height: 22px; }
    .pk-notes { font-size: 9.5pt; white-space: pre-wrap; }

    /* CEU certificate page: the certificate is its own full-page document,
       so the packet gives it the whole sheet and sits it in a frame. */
    .pk-page-cert { padding: 0; }
    .pk-cert-frame {
      width: 100%;
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .pk-cert-frame iframe {
      width: 100%;
      height: 100%;
      border: 0;
    }

    .pk-foot {
      margin-top: auto;
      padding-top: 10px;
      border-top: 1px solid #eef0f2;
      display: flex;
      justify-content: space-between;
      color: #8a8a8a;
      font-size: 7.5pt;
    }

    @media print {
      body { background: #fff; }
      .pk-page { box-shadow: none; }
    }
  `;
}

/**
 * Renders the whole packet.
 *
 * `preview` adds a grey backdrop and page shadows so the iframe shows the
 * sheets as pages rather than as one endless scroll. The printed document is
 * the same markup either way.
 */
export function renderPacketHtml(input: PacketRenderInput, preview: boolean): string {
  const { detail, sections, notes, evalQuestions, ceuCertificates } = input;
  const { workshop, roster } = detail;
  const hasRoster = roster.length > 0;

  const rosterChunks = chunk(roster, ROSTER_ROWS_PER_PAGE);
  const pages: string[] = [];

  for (const kind of sections) {
    switch (kind) {
      case 'sign-in': {
        const chunks = rosterChunks.length ? rosterChunks : [[]];
        chunks.forEach((rows, i) => {
          pages.push(signInSheet(workshop, rows, i + 1, chunks.length));
        });
        break;
      }
      case 'ceu': {
        if (roster.length === 0) {
          pages.push(ceuCertificatePage('', true));
          break;
        }
        for (const row of roster) {
          pages.push(ceuCertificatePage(ceuCertificates?.get(row.index) ?? '', false));
        }
        break;
      }
      case 'participant-list': {
        const chunks = rosterChunks.length ? rosterChunks : [[]];
        chunks.forEach((rows, i) => {
          pages.push(participantListSheet(workshop, rows, i + 1, chunks.length));
        });
        break;
      }
      case 'eval-teacher':
        pages.push(evaluationSheet(workshop, 'teacher', hasRoster, evalQuestions));
        break;
      case 'eval-parent':
        pages.push(evaluationSheet(workshop, 'parent', hasRoster, evalQuestions));
        break;
      case 'codification':
        pages.push(codificationSheet(workshop, detail));
        break;
    }
  }

  // The preview looks like pages on a desk. That dressing is screen-only:
  // staff print the packet straight from the preview iframe, and a grey
  // backdrop would otherwise print as a grey band behind every sheet.
  const previewCss = preview
    ? `
      @media screen {
        body { background: #5b6670; padding: 24px 0; }
        .pk-page {
          margin: 0 auto 24px;
          box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
        }
      }
      @media print {
        body { background: #fff; padding: 0; }
        .pk-page { margin: 0; box-shadow: none; }
      }
    `
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(workshop.workshopCode ?? 'Packet')} — ${esc(workshop.workshopName)}</title>
<style>${stylesheet(detail.printSetup)}${previewCss}</style>
</head>
<body>
${pages.join('\n')}
</body>
</html>`;
}

/** The date text the packet prints, e.g. "Wednesday, April 8, 2027". */
export function formatPacketDate(startDate: string | null, datesText: string | null): string | null {
  if (!startDate) return datesText;
  const d = new Date(`${startDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return datesText;
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export { tidyTime };
