import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseScoCsv,
  parseMoney,
  splitCsvLine,
  matchRow,
  rowIdentity,
  identitiesFor,
  normaliseItemName,
  nameSimilarity,
  bestWorkshop,
  canAutoResolve,
  classifyItem,
  parseItemDate,
  NAME_MATCH_THRESHOLD,
  REQUIRED_COLUMNS,
  type MatchCandidate,
} from '../src/services/schoolcash.js';

/**
 * School Cash parsing and matching. Pure, so these run without a database —
 * which matters because the matching rules are the part most likely to be
 * wrong in a way nobody notices until a payment lands on the wrong
 * registration.
 *
 * The fixture is committed. The real vendor exports live in database/ and are
 * gitignored because they carry purchaser names and email addresses, so CI has
 * never had them — reading one at module load took the whole suite down with
 * ENOENT. Tests that need the real export check for it first and skip.
 */

const FIXTURE = path.resolve(__dirname, 'fixtures/sco-items.csv');
const OLD_FIXTURE = FIXTURE;

/** The real exports, when running locally. Absent in CI. */
const REAL_OLD = path.resolve(__dirname, '../../../database/ItemOrderReport_1793719554413.csv');
const REAL_NEW = path.resolve(__dirname, '../../../database/ItemOrderReport_1795535397115.csv');
const NEW_FIXTURE = fs.existsSync(REAL_NEW) ? REAL_NEW : FIXTURE;

describe('splitCsvLine', () => {
  it('splits plain fields', () => {
    expect(splitCsvLine('a,b,c')).toEqual(['a', 'b', 'c']);
  });

  it('keeps commas inside quotes', () => {
    expect(splitCsvLine('"Barber, Bria",x')).toEqual(['Barber, Bria', 'x']);
  });

  it('handles doubled quotes', () => {
    expect(splitCsvLine('"say ""hi""",b')).toEqual(['say "hi"', 'b']);
  });

  it('keeps empty fields, which carry meaning in this file', () => {
    expect(splitCsvLine('a,,c')).toEqual(['a', '', 'c']);
  });
});

describe('parseMoney', () => {
  it('parses the vendor format', () => {
    expect(parseMoney('$312.00')).toBe(312);
    expect(parseMoney('$1,234.50')).toBe(1234.5);
    expect(parseMoney('$0.00')).toBe(0);
    expect(parseMoney('-12.00')).toBe(-12);
  });

  it('returns null for blanks and non-numbers', () => {
    expect(parseMoney('')).toBeNull();
    expect(parseMoney(null)).toBeNull();
    expect(parseMoney('n/a')).toBeNull();
  });
});

describe('parseScoCsv', () => {
  it('parses the committed fixture', () => {
    const text = fs.readFileSync(FIXTURE, 'utf8');
    const result = parseScoCsv(text);

    expect(result.ok).toBe(true);
    expect(result.rows.length).toBeGreaterThan(5);

    const first = result.rows[0]!;
    expect(first.purchaserEmail).toBe('test.purchaser0@example.invalid');
    expect(first.itemName).toContain('Appleseeds');
    expect(parseMoney(first.itemBalance)).toBe(300);
    expect(parseMoney(first.transactionFee)).toBe(12);
    expect(parseMoney(first.paidAmount)).toBe(312);
  });

  it('parses the real Item Order Report when it is present', () => {
    if (!fs.existsSync(REAL_OLD)) return; // gitignored; absent in CI.
    const result = parseScoCsv(fs.readFileSync(REAL_OLD, 'utf8'));
    expect(result.ok).toBe(true);
    expect(result.rows.length).toBeGreaterThan(90);
  });

  it('strips a BOM from the first header so the first column still matches', () => {
    // The vendor file carries a UTF-8 BOM. A stale one turns the first header
    // into "\uFEFFSchool Year" and the column silently stops matching.
    const text = `\uFEFF${fs.readFileSync(FIXTURE, 'utf8')}`;
    const result = parseScoCsv(text);
    expect(result.ok).toBe(true);
    expect(Object.keys(result.rows[0]!.raw)).toContain('School Year');
  });

  it('normalises the purchaser email to lower case', () => {
    const csv = [
      REQUIRED_COLUMNS.join(','),
      'Bria@Example.ORG,Item,1,$300.00,$12.00,09/15/2026',
    ].join('\n');
    const result = parseScoCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.rows[0]!.purchaserEmail).toBe('bria@example.org');
  });

  it('rejects a file that is not an Item Order Report, naming what is missing', () => {
    const result = parseScoCsv('foo,bar\n1,2');
    expect(result.ok).toBe(false);
    expect(result.missing).toContain('Purchaser Email');
    expect(result.missing).toContain('Item Name');
    expect(result.rows).toEqual([]);
  });

  it('rejects an empty file', () => {
    expect(parseScoCsv('').ok).toBe(false);
  });

  it('accepts a file with extra columns present', () => {
    const csv = [
      `${REQUIRED_COLUMNS.join(',')},Student Number,Grade`,
      'a@b.org,Item,1,$10.00,$0.40,09/15/2026,,',
    ].join('\n');
    const result = parseScoCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(1);
  });
});

describe('matchRow', () => {
  const one: MatchCandidate[] = [{ registrationId: 11, owed: 300 }];
  const two: MatchCandidate[] = [
    { registrationId: 21, owed: 300 },
    { registrationId: 22, owed: 100 },
  ];
  const twoSame: MatchCandidate[] = [
    { registrationId: 31, owed: 300 },
    { registrationId: 32, owed: 300 },
  ];

  it('rule 1: one candidate is high confidence by email', () => {
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false }, one);
    expect(r).toMatchObject({ confidence: 'High', method: 'email', registrationId: 11 });
  });

  it('rule 2: several candidates resolved by the item balance', () => {
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false }, two);
    expect(r).toMatchObject({ confidence: 'High', method: 'email+amount', registrationId: 21 });
  });

  it('rule 2 uses the item balance, not the gross charge', () => {
    // The real row is $312 charged for a $300 item. Matching on 312 would
    // find nothing; matching on the balance finds the $300 registration.
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false }, two);
    expect(r.registrationId).toBe(21);
  });

  it('rule 1: exactly one candidate for the resolved workshop', () => {
    // The caller passes only candidates for the resolved workshop, so a single
    // candidate means there is nothing to choose between.
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 999, alreadyApplied: false }, [
      { registrationId: 51, owed: 100, registeredOn: '2026-01-05' },
    ]);
    expect(r).toMatchObject({ confidence: 'High', method: 'email', registrationId: 51 });
  });

  it('rule 1 does not consider other workshops — the caller scopes them', () => {
    // Regression: matching used to look at every unpaid registration the
    // participant had, which put payments against workshops from 2011. The
    // matcher now only ever sees the resolved workshop's candidates, so no
    // amount or recency can pull in a different one.
    const otherWorkshopOnly: MatchCandidate[] = [];
    const r = matchRow(
      { purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false },
      otherWorkshopOnly,
    );
    expect(r.confidence).toBe('None');
    expect(r.registrationId).toBeNull();
    expect(r.note).toContain('No unpaid registration for this workshop');
  });

  it('rule 2: several for the workshop, the amount picks one', () => {
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false }, two);
    expect(r).toMatchObject({ confidence: 'High', method: 'email+amount', registrationId: 21 });
  });

  it('rule 2 uses the item balance, not the gross charge', () => {
    // The real row is $312 charged for a $300 item. Matching on 312 would
    // find nothing; matching on the balance finds the $300 registration.
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false }, two);
    expect(r.registrationId).toBe(21);
  });

  it('rule 3: several for the workshop and the amount settles nothing — a human decides', () => {
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 999, alreadyApplied: false }, two);
    expect(r.confidence).toBe('Low');
    expect(r.registrationId).toBeNull();
    expect(r.note).toContain('none matching the amount');
  });

  it('rule 3: two candidates at the same amount are ambiguous, not a coin flip', () => {
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false }, twoSame);
    expect(r).toMatchObject({ confidence: 'Low', registrationId: null });
  });

  it('never picks by recency — an ambiguous pair stays for a human', () => {
    // Recency was removed deliberately: two unpaid registrations for the same
    // workshop are rare, and silently taking the newer one would hide a real
    // ambiguity instead of surfacing it.
    const dated: MatchCandidate[] = [
      { registrationId: 61, owed: 100, registeredOn: '2026-01-05' },
      { registrationId: 62, owed: 200, registeredOn: '2026-09-01' },
    ];
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 999, alreadyApplied: false }, dated);
    expect(r.confidence).toBe('Low');
  });

  it('excludes registrations made after the purchase', () => {
    const dated: MatchCandidate[] = [
      { registrationId: 71, owed: 100, registeredOn: '2026-01-05' },
      { registrationId: 72, owed: 450, registeredOn: '2026-12-01' },
    ];
    // Purchased in September: the December registration did not exist yet.
    const r = matchRow(
      { purchaserEmail: 'a@b.org', itemBalance: 999, alreadyApplied: false, purchasedOn: '2026-09-15' },
      dated,
    );
    expect(r.registrationId).toBe(71);
  });

  it('reports None when every registration postdates the purchase', () => {
    const dated: MatchCandidate[] = [{ registrationId: 81, owed: 100, registeredOn: '2026-12-01' }];
    const r = matchRow(
      { purchaserEmail: 'a@b.org', itemBalance: 100, alreadyApplied: false, purchasedOn: '2026-09-15' },
      dated,
    );
    expect(r.confidence).toBe('None');
    expect(r.note).toContain('after this purchase');
  });

  it('matches a purchaser who is already enrolled and paid for the workshop', () => {
    // Regression: "Early Childhood Directors' Forum" has 29 registrations and
    // all 29 are paid. The purchaser holds a place on the resolved workshop,
    // so this is a match — the money simply arrived another way. Reporting it
    // as unmatched left 29 people looking unaccounted for.
    const r = matchRow(
      {
        purchaserEmail: 'bria@appleseedspreschool.org',
        itemBalance: 100,
        alreadyApplied: false,
        enrolledInWorkshop: true,
      },
      [{ registrationId: 767017, owed: 0, paidAmount: 100, paidOn: '2026-09-22' }],
    );
    expect(r.confidence).toBe('High');
    expect(r.registrationId).toBe(767017);
    expect(r.alreadyPaid).toBe(true);
    // No note: every row in the file is a payment already made, so saying so
    // on each row is noise. `alreadyPaid` is what keeps it out of apply.
    expect(r.note).toBeNull();
  });

  it('does not call it already paid when the purchaser is not enrolled', () => {
    const r = matchRow(
      {
        purchaserEmail: 'nobody@example.org',
        itemBalance: 100,
        alreadyApplied: false,
        enrolledInWorkshop: false,
      },
      [],
    );
    expect(r.confidence).toBe('None');
    expect(r.alreadyPaid).toBeFalsy();
    expect(r.note).toBe('No unpaid registration for this workshop.');
  });

  it('still matches an unpaid place when the purchaser is enrolled', () => {
    const r = matchRow(
      {
        purchaserEmail: 'bria@appleseedspreschool.org',
        itemBalance: 100,
        alreadyApplied: false,
        enrolledInWorkshop: true,
      },
      [{ registrationId: 41, owed: 100, paidAmount: 0 }],
    );
    expect(r.confidence).toBe('High');
    expect(r.registrationId).toBe(41);
    expect(r.alreadyPaid).toBeFalsy();
  });

  it('says why a purchaser with no registration on the workshop stays unmatched', () => {
    // Regression: these rows were reported as "no workshop resolved yet" even
    // though the workshop was resolved, which sent an admin looking in the
    // wrong place. The note must name the real reason. (A purchaser who *is*
    // enrolled and already paid is a match — see the already-paid test above.)
    const r = matchRow(
      { purchaserEmail: 'bria@appleseedspreschool.org', itemBalance: 100, alreadyApplied: false },
      [],
    );
    expect(r.confidence).toBe('None');
    expect(r.note).toBe('No unpaid registration for this workshop.');
    expect(r.note).not.toContain('workshop resolved');
  });

  it('rule 4: an email with no participant is still "None" for the pure matcher', () => {
    // The pure matcher cannot see the participant table. The caller decides
    // that an unknown email is a new purchaser and promotes it to High —
    // see the "new purchaser" case in the route tests below.
    const r = matchRow({ purchaserEmail: 'nobody@example.org', itemBalance: 300, alreadyApplied: false }, []);
    expect(r).toMatchObject({ confidence: 'None', registrationId: null });
  });

  it('a participant with no unpaid registration is "None", not a failure', () => {
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false }, []);
    expect(r.confidence).toBe('None');
    expect(r.note).toContain('No unpaid registration');
  });

  it('rule 5: an already-applied row is a duplicate regardless of candidates', () => {
    const r = matchRow({ purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: true }, one);
    expect(r).toMatchObject({ confidence: 'Duplicate', registrationId: null });
  });

  it('a row with no purchaser email cannot match', () => {
    const r = matchRow({ purchaserEmail: null, itemBalance: 300, alreadyApplied: false }, one);
    expect(r).toMatchObject({ confidence: 'None', registrationId: null });
  });

  it('tolerates a candidate with no known owed amount', () => {
    const r = matchRow(
      { purchaserEmail: 'a@b.org', itemBalance: 300, alreadyApplied: false },
      [{ registrationId: 41, owed: null }, { registrationId: 42, owed: 100 }],
    );
    // Undated and no amount match: ambiguous, so a human decides.
    expect(r.confidence).toBe('Low');
  });
});

/**
 * Row identity is what stops a cumulative re-upload paying the same purchase
 * twice. The vendor export carries no receipt or payment id — `ExternalId1`
 * is blank on every row — so identity has to come from the row's content.
 */
describe('normaliseItemName', () => {
  it('strips a single trailing date', () => {
    expect(normaliseItemName('Handwriting: The Building Blocks- 9/15/26')).toBe(
      'Handwriting: The Building Blocks',
    );
    expect(normaliseItemName('A Guided Observation of the Demonstration Preschool Classroom (DPS) 10/1')).toBe(
      'A Guided Observation of the Demonstration Preschool Classroom (DPS)',
    );
  });

  it('strips a comma-separated list of dates', () => {
    expect(normaliseItemName("Early Childhood Directors' Forum- 11/10/26, 2/23/27, 4/27/27")).toBe(
      "Early Childhood Directors' Forum",
    );
  });

  it('strips a four-digit year', () => {
    expect(normaliseItemName('Positive Solutions for Families- The Power of Routines- 1/11/2027')).toBe(
      'Positive Solutions for Families- The Power of Routines',
    );
  });

  it('leaves a name with no date alone', () => {
    expect(normaliseItemName('Sensory Processing and Self-Regulation')).toBe(
      'Sensory Processing and Self-Regulation',
    );
  });

  it('does not strip a name that merely ends in a number', () => {
    expect(normaliseItemName('Session 4')).toBe('Session 4');
    expect(normaliseItemName('Cohort 2026')).toBe('Cohort 2026');
  });

  it('tolerates null and blank', () => {
    expect(normaliseItemName(null)).toBe('');
    expect(normaliseItemName('   ')).toBe('');
  });

  it('normalises every dated item in the real export to a name the app could hold', () => {
    const p = fs.existsSync(NEW_FIXTURE) ? NEW_FIXTURE : null;
    if (!p) return;
    const rows = parseScoCsv(fs.readFileSync(p, 'utf8')).rows;
    const names = new Set(rows.map((r) => r.itemName ?? ''));

    // Every normalised name must be non-empty and must not still end in a date.
    for (const n of names) {
      const norm = normaliseItemName(n);
      expect(norm.length).toBeGreaterThan(0);
      expect(norm).not.toMatch(/\d{1,2}\/\d{1,2}/);
    }
  });
});

describe('parseItemDate', () => {
  it('reads an explicit two-digit year', () => {
    expect(parseItemDate('Handwriting: The Building Blocks- 9/15/26')).toBe('2026-09-15');
    expect(parseItemDate('A Guided Observation of the Demonstration Preschool Classroom (DPS)- 1/28/27')).toBe(
      '2027-01-28',
    );
  });

  it('reads an explicit four-digit year', () => {
    expect(parseItemDate('Positive Solutions for Families- The Power of Routines- 1/11/2027')).toBe(
      '2027-01-11',
    );
  });

  it('infers the year from the purchase date when the name omits it', () => {
    // Bought 2026-09-30 for an October session: same year.
    expect(parseItemDate('A Guided Observation of the Demonstration Preschool Classroom (DPS) 10/1', '2026-09-30')).toBe(
      '2026-10-01',
    );
    // Bought 2026-12-15 for a January session: next year.
    expect(parseItemDate('A Guided Observation of the Demonstration Preschool Classroom (DPS) 1/28', '2026-12-15')).toBe(
      '2027-01-28',
    );
  });

  it('returns null when the name has no date', () => {
    expect(parseItemDate('Sensory Processing and Self-Regulation')).toBeNull();
    expect(parseItemDate(null)).toBeNull();
  });

  it('returns null when an undated item has no purchase date to infer from', () => {
    expect(parseItemDate('A Guided Observation of the Blended Classroom (BC) 11/10', null)).toBeNull();
  });

  it('rejects a date that does not exist', () => {
    expect(parseItemDate('Something- 2/30/26')).toBeNull();
    expect(parseItemDate('Something- 13/1/26')).toBeNull();
  });
});

describe('nameSimilarity', () => {
  it('is 1 for identical names', () => {
    expect(nameSimilarity('Sensory Processing and Self-Regulation', 'Sensory Processing and Self-Regulation')).toBe(1);
  });

  it('ignores punctuation and case', () => {
    const score = nameSimilarity(
      'Positive Solutions for Families- The Power of Routines',
      'Positive Solutions for Families - The Power of Routines',
    );
    expect(score).toBe(1);
  });

  it('is 0 for unrelated workshops', () => {
    expect(nameSimilarity('Sensory Processing and Self-Regulation', "Early Childhood Directors' Forum")).toBe(0);
  });

  it('is 0 when either side is missing', () => {
    expect(nameSimilarity(null, 'Anything')).toBe(0);
    expect(nameSimilarity('Anything', null)).toBe(0);
  });

  it('scores a partial overlap below the threshold', () => {
    // Shares only "Families", which is too generic to identify a workshop.
    const score = nameSimilarity(
      'Positive Solutions for Families - The Power of Routines',
      'Positive Solutions for Families - Keeping it Positive',
    );
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(NAME_MATCH_THRESHOLD);
  });

  it('accepts a real pairing from the export', () => {
    // The vendor item, normalised, against the workshop name in this app.
    const item = normaliseItemName('A Guided Observation of the Demonstration Preschool Classroom (DPS) 10/1');
    expect(
      nameSimilarity(item, 'A Guided Observation of the Demonstration Preschool Classroom (DPS)'),
    ).toBeGreaterThanOrEqual(NAME_MATCH_THRESHOLD);
  });
});

describe('bestWorkshop', () => {
  const options = [
    { workshopId: 1, workshopName: 'Sensory Processing and Self-Regulation', workshopCode: 'TPB2788', startDate: '2026-10-01', price: 25 },
    { workshopId: 2, workshopName: "Early Childhood Directors' Forum", workshopCode: 'TPB2400D', startDate: '2026-11-10', price: 100 },
    { workshopId: 3, workshopName: 'A Guided Observation of the Blended Classroom (BC)', workshopCode: 'BC1', startDate: '2026-09-01', price: 300 },
    { workshopId: 4, workshopName: 'A Guided Observation of the Demonstration Preschool Classroom (DPS)', workshopCode: 'DPS1', startDate: '2026-09-01', price: 300 },
  ];

  it('suggests the exact workshop', () => {
    const best = bestWorkshop('Sensory Processing and Self-Regulation', options);
    expect(best?.workshopId).toBe(1);
    expect(best?.score).toBe(1);
  });

  it('does not confuse two Guided Observation workshops', () => {
    // Regression: threshold 0.5 paired (BC) with (DPS). They are different
    // workshops and must not be suggested for each other.
    const best = bestWorkshop('A Guided Observation of the Blended Classroom (BC)', options);
    expect(best?.workshopId).toBe(3);
    expect(best?.workshopId).not.toBe(4);
  });

  it('returns null when nothing is close enough', () => {
    expect(bestWorkshop('Arts Together- Group Registration (Fall)', options)).toBeNull();
  });

  // Regression: the case above passed only because `options` happened to hold
  // no "Group Registration" workshop. Against the real database, the word
  // "group" is shared with 34 workshops, and a site booking paired with
  // "A Guided Observation Group Follow Up" at 0.50 — above the 0.25 suggest
  // threshold, so it was offered as a confident suggestion for a booking that
  // is not a workshop at all.
  it('does not pair a site booking with a workshop that merely shares "group"', () => {
    const realWorld = [
      ...options,
      { workshopId: 5, workshopName: 'A Guided Observation Group Follow Up', workshopCode: 'GO5', startDate: '2026-09-01', price: 300 },
      { workshopId: 6, workshopName: 'PAT Group Meeting Positive Discipline', workshopCode: 'PG6', startDate: '2026-09-01', price: 0 },
      { workshopId: 7, workshopName: 'TLC Study Group', workshopCode: 'TG7', startDate: '2026-09-01', price: 0 },
    ];

    expect(bestWorkshop('Arts Together- Group Registration (Fall)', realWorld)).toBeNull();
    expect(bestWorkshop('Hudson Memorial Preschool- Group Registration', realWorld)).toBeNull();
  });

  it('does not trust a site booking even when a workshop shares its name', () => {
    // "Soapstone Preschool- Group Registration" exists as a workshop, but a
    // booking is a school buying a day — the workshop record is a different
    // thing that happens to share the name. Resolving it automatically would
    // put one school's money on the wrong record, so it waits for a human.
    const realWorld = [
      ...options,
      { workshopId: 8, workshopName: 'Soapstone Preschool- Group Registration', workshopCode: 'SP8', startDate: '2026-09-01', price: 235 },
    ];

    expect(bestWorkshop('Soapstone Preschool- Group Registration', realWorld)).toBeNull();
    expect(bestWorkshop('Hudson Memorial Preschool- Group Registration', realWorld)).toBeNull();
    expect(bestWorkshop('Arts Together- Group Registration (Fall)', realWorld)).toBeNull();
  });

  it('still suggests the real workshop behind a classroom discount', () => {
    // A discount names the workshop it belongs to, so it should resolve.
    const realWorld = [
      ...options,
      { workshopId: 9, workshopName: 'Beyond the Battle: Mastering Positive Discipline- A 3-Week Blueprint for Parents', workshopCode: 'BB9', startDate: '2026-09-01', price: 25 },
    ];
    const best = bestWorkshop(
      'Beyond the Battle: Mastering Positive Discipline- Classroom Discount',
      realWorld,
    );
    expect(best?.workshopId).toBe(9);
  });

  it('classifies the three kinds of item', () => {
    expect(classifyItem('Handwriting: The Building Blocks')).toBe('Workshop');
    expect(classifyItem('Hudson Memorial Preschool- Group Registration')).toBe('SiteBooking');
    expect(classifyItem('Beyond the Battle: Mastering Positive Discipline- Classroom Discount')).toBe('Discount');
    expect(classifyItem(null)).toBe('Workshop');
  });

  it('returns null for a blank or missing name', () => {
    expect(bestWorkshop(null, options)).toBeNull();
    expect(bestWorkshop('', options)).toBeNull();
  });
});

describe('repeated workshop names', () => {
  // Regression: "Handwriting: The Building Blocks" has four sessions. The
  // 9/15/26 item resolved to the latest one (2027-01-12) and the fall
  // participants were registered on it. The session date in the item name is
  // the only thing that can tell the sessions apart.
  const sessions = [
    { workshopId: 2909, workshopName: 'Handwriting: The Building Blocks', workshopCode: 'TPB2622', startDate: '2025-10-09', price: 25 },
    { workshopId: 2910, workshopName: 'Handwriting: The Building Blocks', workshopCode: 'TPB2630', startDate: '2026-01-15', price: 25 },
    { workshopId: 2928, workshopName: 'Handwriting: The Building Blocks', workshopCode: 'TPB2767', startDate: '2026-09-15', price: 25 },
    { workshopId: 2992, workshopName: 'Handwriting: The Building Blocks', workshopCode: 'TPB2777', startDate: '2027-01-12', price: null },
  ];

  it('picks the session whose date matches the item name', () => {
    const name = normaliseItemName('Handwriting: The Building Blocks- 9/15/26');
    const date = parseItemDate('Handwriting: The Building Blocks- 9/15/26', '2026-09-11');
    const best = bestWorkshop(name, sessions, date);
    expect(best?.workshopId).toBe(2928);
    expect(canAutoResolve(name, sessions, best, date)).toBe(true);
  });

  it('reads the date from the raw item name, not the normalised one', () => {
    // buildItems normalises the item name for grouping, which strips the date.
    // The date has to be read before that, or it is lost and the item falls back
    // to "ambiguous" — the exact bug that let the 9/15/26 item land on 2992.
    const raw = 'Handwriting: The Building Blocks- 9/15/26';
    const name = normaliseItemName(raw);
    expect(parseItemDate(name, '2026-09-11')).toBeNull();
    const date = parseItemDate(raw, '2026-09-11');
    expect(date).toBe('2026-09-15');
    const best = bestWorkshop(name, sessions, date);
    expect(best?.workshopId).toBe(2928);
    expect(canAutoResolve(name, sessions, best, date)).toBe(true);
  });

  it('does not auto-resolve a repeated name when the date picks no session', () => {
    const name = normaliseItemName('Handwriting: The Building Blocks- 3/4/26');
    const date = parseItemDate('Handwriting: The Building Blocks- 3/4/26', '2026-01-01');
    const best = bestWorkshop(name, sessions, date);
    // A suggestion is still offered for display, but it is not safe to accept.
    expect(best).not.toBeNull();
    expect(canAutoResolve(name, sessions, best, date)).toBe(false);
  });

  it('does not auto-resolve a repeated name when the item carries no date', () => {
    const name = 'Handwriting: The Building Blocks';
    const best = bestWorkshop(name, sessions, null);
    expect(best).not.toBeNull();
    expect(canAutoResolve(name, sessions, best, null)).toBe(false);
  });

  it('auto-resolves a name that maps to exactly one session', () => {
    const unique = [
      { workshopId: 3004, workshopName: 'Building Little Hands: Fine Motor Development and Activities for Preschoolers', workshopCode: 'PTPB2790', startDate: '2027-03-02', price: 25 },
    ];
    const name = 'Building Little Hands: Fine Motor Development and Activities for Preschoolers';
    const best = bestWorkshop(name, unique, null);
    expect(best?.workshopId).toBe(3004);
    expect(canAutoResolve(name, unique, best, null)).toBe(true);
  });

  it('prefers the dated session even when a name is only a near match', () => {
    // Two DPS sessions, and the item names a date that belongs to the older one.
    const dps = [
      { workshopId: 2957, workshopName: 'A Guided Observation of the Demonstration Preschool Classroom (DPS)', workshopCode: 'TDB2707', startDate: '2026-10-29', price: 30 },
      { workshopId: 3005, workshopName: 'A Guided Observation of the Demonstration Preschool Classroom (DPS)', workshopCode: 'TDB2714', startDate: '2027-03-09', price: null },
    ];
    const raw = 'A Guided Observation of the Demonstration Preschool Classroom (DPS) 10/29';
    const name = normaliseItemName(raw);
    const date = parseItemDate(raw, '2026-10-20');
    const best = bestWorkshop(name, dps, date);
    expect(best?.workshopId).toBe(2957);
    expect(canAutoResolve(name, dps, best, date)).toBe(true);
  });
});

describe('rowIdentity', () => {
  const base = {
    purchaserEmail: 'bria@example.org',
    itemId: '48692',
    purchasedDate: '09/15/2026',
    itemBalance: '$300.00',
    paidAmount: '$312.00',
    payments: '$312.00 - CreditCard (Online) - 09/15/26',
  };

  it('is stable for the same purchase', () => {
    expect(rowIdentity(base)).toBe(rowIdentity({ ...base }));
  });

  it('ignores email case, which varies between exports', () => {
    expect(rowIdentity({ ...base, purchaserEmail: 'BRIA@Example.ORG' })).toBe(rowIdentity(base));
  });

  it('separates different items', () => {
    expect(rowIdentity({ ...base, itemId: '99999' })).not.toBe(rowIdentity(base));
  });

  it('separates different purchase dates', () => {
    expect(rowIdentity({ ...base, purchasedDate: '09/16/2026' })).not.toBe(rowIdentity(base));
  });

  it('separates two purchases of the same item on the same day by the payment line', () => {
    const second = { ...base, payments: '$312.00 - CreditCard (Online) - 09/15/26 (2)' };
    expect(rowIdentity(second)).not.toBe(rowIdentity(base));
  });

  it('tolerates nulls without collapsing distinct rows', () => {
    const a = rowIdentity({ ...base, purchaserEmail: null });
    const b = rowIdentity({ ...base, purchaserEmail: '' });
    expect(a).toBe(b);
    expect(a).not.toBe(rowIdentity(base));
  });

  it('produces the same identity from both real exports for shared rows', () => {
    // The 24 Nov file is the 15 Nov file plus 8 rows. Every row they share
    // must hash identically, or a re-upload would pay those rows again.
    // Skipped in CI, where the real exports are absent.
    if (!fs.existsSync(REAL_OLD) || !fs.existsSync(REAL_NEW)) return;

    const oldRows = parseScoCsv(fs.readFileSync(REAL_OLD, 'utf8')).rows;
    const newRows = parseScoCsv(fs.readFileSync(REAL_NEW, 'utf8')).rows;

    const oldIds = identitiesFor(oldRows);
    const newIds = new Set(identitiesFor(newRows));
    const shared = oldIds.filter((id) => newIds.has(id));

    expect(oldRows).toHaveLength(98);
    expect(newRows).toHaveLength(106);
    // Every one of the 98 earlier rows is recognised in the later export.
    expect(shared).toHaveLength(98);
  });

  it('numbers exact repeats so two identical purchases stay distinct', () => {
    // Both files contain rows identical in every column: someone bought the
    // same item twice in one order. Collapsing them would silently drop a
    // payment.
    const rows = parseScoCsv(fs.readFileSync(OLD_FIXTURE, 'utf8')).rows;
    const ids = identitiesFor(rows);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
