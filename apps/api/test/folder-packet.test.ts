import { describe, expect, it } from 'vitest';
import {
  SECTION_ORDER,
  buildSections,
  formatPacketDate,
  renderPacketHtml,
  sectionPageCount,
  tidyTime,
} from '../src/services/folder-packet.js';
import type { PacketDetail, PacketRosterRow, PacketSectionKind } from '@pe/shared';

/**
 * Folder packet layout.
 *
 * The page arithmetic is what the contents panel and every printed footer
 * quote, so an error here tells staff to look on the wrong sheet. These tests
 * pin the numbers rather than the markup.
 */

function rosterOf(n: number): PacketRosterRow[] {
  return Array.from({ length: n }, (_, i) => ({
    index: i + 1,
    participantId: i + 1,
    name: `Person ${i + 1}`,
    agency: null,
    email: null,
    credit: null,
    attended: null,
  }));
}

function detailFor(participantCount: number): PacketDetail {
  const sections = buildSections(SECTION_ORDER, {
    participantCount,
    rosterEmpty: participantCount === 0,
    hasNotes: false,
  });
  return {
    workshop: {
      workshopId: 1,
      workshopCode: 'PVB2737',
      workshopName: 'Guided Observation',
      schoolYear: '2026-27',
      dateText: 'Thursday, April 8, 2027',
      timeText: '6:30 – 8:00 PM',
      room: null,
      presenterNames: [],
      participantCount,
      rosterEmpty: participantCount === 0,
    },
    sections,
    roster: rosterOf(participantCount),
    printSetup: { paper: 'Letter', orientation: 'Portrait', margin: 0.5, copies: 2 },
    pageCount: sections.reduce((n, s) => n + (s.endPage - s.startPage + 1), 0),
    warnings: [],
  };
}

describe('sectionPageCount', () => {
  it('fits 15 rows on a sign-in or participant-list page', () => {
    expect(sectionPageCount('sign-in', 15)).toBe(1);
    expect(sectionPageCount('sign-in', 16)).toBe(2);
    expect(sectionPageCount('sign-in', 38)).toBe(3);
    expect(sectionPageCount('participant-list', 38)).toBe(3);
  });

  it('gives an empty roster one page rather than none', () => {
    // A workshop with no registrations still needs a sheet saying so; zero
    // pages would make the contents list skip it.
    expect(sectionPageCount('sign-in', 0)).toBe(1);
    expect(sectionPageCount('participant-list', 0)).toBe(1);
    expect(sectionPageCount('ceu', 0)).toBe(1);
  });

  it('prints one CEU certificate per participant', () => {
    expect(sectionPageCount('ceu', 1)).toBe(1);
    expect(sectionPageCount('ceu', 9)).toBe(9);
  });

  it('keeps the slips to a single sheet', () => {
    for (const kind of ['eval-teacher', 'eval-parent', 'codification'] as PacketSectionKind[]) {
      expect(sectionPageCount(kind, 200)).toBe(1);
    }
  });
});

describe('buildSections', () => {
  it('numbers every section consecutively from page 1', () => {
    const sections = buildSections(SECTION_ORDER, {
      participantCount: 38,
      rosterEmpty: false,
      hasNotes: false,
    });

    expect(sections[0]).toMatchObject({ kind: 'sign-in', startPage: 1, endPage: 3 });
    for (let i = 1; i < sections.length; i += 1) {
      expect(sections[i]!.startPage).toBe(sections[i - 1]!.endPage + 1);
    }
  });

  it('counts 38 participants as 3 sign-in + 38 CEU + 3 participant + 3 single sheets', () => {
    const sections = buildSections(SECTION_ORDER, {
      participantCount: 38,
      rosterEmpty: false,
      hasNotes: false,
    });
    // sign-in 3, ceu 38, participant-list 3, eval-teacher 1, eval-parent 1,
    // codification 1 = 47 pages.
    const total = sections.reduce((n, s) => n + (s.endPage - s.startPage + 1), 0);
    expect(total).toBe(47);
    expect(sections.find((s) => s.kind === 'codification')!.endPage).toBe(47);
  });

  it('marks an empty roster as unfilled, with a reason', () => {
    const sections = buildSections(SECTION_ORDER, {
      participantCount: 0,
      rosterEmpty: true,
      hasNotes: false,
    });
    expect(sections.find((s) => s.kind === 'sign-in')).toMatchObject({
      filled: false,
      note: 'No participants registered yet',
    });
    expect(sections.find((s) => s.kind === 'participant-list')!.filled).toBe(false);
    expect(sections.find((s) => s.kind === 'ceu')!.filled).toBe(false);
  });

  it('renumbers when a section is left out', () => {
    const without = SECTION_ORDER.filter((k) => k !== 'codification');
    const sections = buildSections(without, {
      participantCount: 1,
      rosterEmpty: false,
      hasNotes: true,
    });
    // sign-in 1, ceu 1, participant-list 1, eval-teacher 1, eval-parent 1 = 5
    const total = sections.reduce((n, s) => n + (s.endPage - s.startPage + 1), 0);
    expect(total).toBe(5);
    expect(sections.some((s) => s.kind === 'codification')).toBe(false);
  });
});

describe('renderPacketHtml', () => {
  it('renders exactly as many sheets as the contents list promises', () => {
    // The two must never disagree: the footer says "Page 4 of 47" and the
    // panel says "p. 4", and both come from this count.
    const detail = detailFor(38);
    const html = renderPacketHtml(
      { detail, sections: SECTION_ORDER, notes: null },
      false,
    );
    const rendered = (html.match(/<section class="pk-page/g) ?? []).length;
    expect(rendered).toBe(detail.pageCount);
  });

  it('paginates the participant list the same way as the sign-in sheet', () => {
    const detail = detailFor(38);
    const html = renderPacketHtml(
      { detail, sections: ['participant-list'], notes: null },
      false,
    );
    const rendered = (html.match(/<section class="pk-page/g) ?? []).length;
    expect(rendered).toBe(3);
  });

  it('renders one CEU certificate page per participant', () => {
    const detail = detailFor(3);
    const certs = new Map<number, string>([
      [1, '<p>cert one</p>'],
      [2, '<p>cert two</p>'],
      [3, '<p>cert three</p>'],
    ]);
    const html = renderPacketHtml(
      { detail, sections: ['ceu'], notes: null, ceuCertificates: certs },
      false,
    );
    const rendered = (html.match(/<section class="pk-page/g) ?? []).length;
    expect(rendered).toBe(3);
    expect(html).toContain('<p>cert one</p>');
    expect(html).toContain('<p>cert three</p>');
  });

  it('prints a note instead of a blank page when nobody is registered', () => {
    const detail = detailFor(0);
    const html = renderPacketHtml({ detail, sections: ['ceu'], notes: null }, false);
    expect(html).toContain('No participants registered yet');
  });

  it('escapes workshop names rather than emitting raw markup', () => {
    const detail = detailFor(1);
    detail.workshop.workshopName = 'Taming the "No!" Phase <script>alert(1)</script>';
    const html = renderPacketHtml({ detail, sections: ['sign-in'], notes: null }, false);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('applies the print setup to the page size', () => {
    const detail = detailFor(1);
    detail.printSetup = { paper: 'Legal', orientation: 'Landscape', margin: 0.75, copies: 1 };
    const html = renderPacketHtml({ detail, sections: ['sign-in'], notes: null }, false);
    expect(html).toContain('size: 14in 8.5in');
    expect(html).toContain('padding: 0.75in');
  });
});

describe('formatPacketDate', () => {
  it('spells out the weekday for the packet header', () => {
    expect(formatPacketDate('2027-04-08', null)).toBe('Thursday, April 8, 2027');
  });

  it('falls back to the stored text when there is no date', () => {
    expect(formatPacketDate(null, 'April 8')).toBe('April 8');
    expect(formatPacketDate(null, null)).toBeNull();
  });
});

describe('tidyTime', () => {
  it('normalises the dash the database stores', () => {
    expect(tidyTime('8:50 AM- 10:50 AM')).toBe('8:50 AM – 10:50 AM');
  });

  it('passes null through', () => {
    expect(tidyTime(null)).toBeNull();
  });
});

describe('evaluation sheet questions', () => {
  /**
   * The sheet a participant fills in must ask the questions their answers are
   * recorded against. Before this, a Teacher sheet printed four generic
   * questions while the catalog held ten different ones.
   */
  function evalSheetHtml(evalQuestions?: string[]): string {
    const detail = detailFor(3);
    return renderPacketHtml(
      {
        detail,
        sections: ['eval-teacher'],
        notes: null,
        ...(evalQuestions ? { evalQuestions } : {}),
      },
      false,
    );
  }

  it('prints the workshop catalog questions, in order', () => {
    const html = evalSheetHtml([
      'The goals/objectives were made clear to me.',
      'The presenter was knowledgeable and effective.',
    ]);

    expect(html).toContain('1. The goals/objectives were made clear to me.');
    expect(html).toContain('2. The presenter was knowledgeable and effective.');
    // The free-text line follows the catalog, numbered after it.
    expect(html).toContain('3. What is one thing we could improve?');
  });

  it('falls back to the generic questions when the catalog is empty', () => {
    // 86 Community and 13 Parent Module workshops have no catalog at all; an
    // empty sheet would be worse than a generic one.
    const html = evalSheetHtml([]);

    expect(html).toContain('1. How well did this workshop meet the stated objectives?');
    expect(html).toContain('5. What is one thing we could improve?');
  });

  it('uses the generic questions when none are supplied', () => {
    const html = evalSheetHtml();
    expect(html).toContain('How knowledgeable and prepared was the presenter?');
  });
});
