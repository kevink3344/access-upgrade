import { describe, expect, it } from 'vitest';
import {
  guessMapping,
  mapRow,
  parseCsv,
  parseDateValue,
  parseSheetLink,
  sheetCsvUrl,
  validateImportedRequest,
} from '../src/services/spreadsheet-import.js';

describe('parseSheetLink', () => {
  it('reads the spreadsheet id and gid from an edit link', () => {
    const link = parseSheetLink(
      'https://docs.google.com/spreadsheets/d/1eeV2XS4FBV3OywY2LuHr2lCs1U6zFmmCQBuVPdeQKBg/edit?usp=sharing#gid=1391403465',
    );
    expect(link).toEqual({
      spreadsheetId: '1eeV2XS4FBV3OywY2LuHr2lCs1U6zFmmCQBuVPdeQKBg',
      gid: '1391403465',
    });
  });

  it('accepts a bare id and rejects unrelated text', () => {
    expect(parseSheetLink('1eeV2XS4FBV3OywY2LuHr2lCs1U6zFmmCQBuVPdeQKBg')?.spreadsheetId).toBe(
      '1eeV2XS4FBV3OywY2LuHr2lCs1U6zFmmCQBuVPdeQKBg',
    );
    expect(parseSheetLink('not a link')).toBeNull();
  });

  it('builds the CSV export URL with the tab gid', () => {
    expect(
      sheetCsvUrl({
        spreadsheetId: 'abc',
        gid: '42',
      }),
    ).toBe('https://docs.google.com/spreadsheets/d/abc/gviz/tq?tqx=out:csv&gid=42');
  });
});

describe('parseCsv', () => {
  it('handles quoted fields, doubled quotes and newlines inside quotes', () => {
    const rows = parseCsv('Name,Note\r\n"Smith, Jane","Line 1\nLine ""2"""\r\nBob,Plain\n');
    expect(rows).toEqual([
      ['Name', 'Note'],
      ['Smith, Jane', 'Line 1\nLine "2"'],
      ['Bob', 'Plain'],
    ]);
  });
});

describe('guessMapping', () => {
  it('maps common headers to request fields', () => {
    const mapping = guessMapping([
      'Agency',
      'Request Date',
      'Requested By',
      'Phone',
      'Email',
      'Topic',
      'Participants',
      'Amount Due',
    ]);
    expect(mapping.agencyName).toBe(0);
    expect(mapping.requestDate).toBe(1);
    expect(mapping.requestedBy).toBe(2);
    expect(mapping.requestPhone).toBe(3);
    expect(mapping.requestEmail).toBe(4);
    expect(mapping.description).toBe(5);
    expect(mapping.participantCount).toBe(6);
    expect(mapping.amtDue).toBe(7);
    expect(mapping.dueDate).toBeUndefined();
  });
});

describe('date and money parsing', () => {
  it('reads ISO, US and Google Date() cells', () => {
    expect(parseDateValue('2024-03-05')).toBe('2024-03-05');
    expect(parseDateValue('3/5/2024')).toBe('2024-03-05');
    expect(parseDateValue('Date(2024,2,5)')).toBe('2024-03-05');
    expect(parseDateValue('not a date')).toBeNull();
  });

  it('strips currency formatting from money', () => {
    expect(mapRow(['$1,250.50'], { amtDue: 0 }).amtDue).toBe(1250.5);
  });
});

describe('validateImportedRequest', () => {
  it('rejects a row with no identifying content', () => {
    const row = mapRow(['', '', '', ''], { agencyName: 0, requestedBy: 1, description: 2 });
    expect(validateImportedRequest(row).length).toBeGreaterThan(0);
  });

  it('accepts a row with an agency and contact', () => {
    const row = mapRow(['Oak School', 'Jane Doe', 'jane@example.org', '919-555-0100'], {
      agencyName: 0,
      requestedBy: 1,
      requestEmail: 2,
      requestPhone: 3,
    });
    expect(validateImportedRequest(row)).toEqual([]);
  });
});
