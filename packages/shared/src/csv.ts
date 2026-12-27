/** Thrown for a file that cannot be parsed at all (as opposed to a bad row). */
export class CsvParseError extends Error {
  constructor(readonly reason: 'UNTERMINATED_QUOTE') {
    super(reason);
    this.name = 'CsvParseError';
  }
}

export type CsvDelimiter = ',' | '\t' | ';';

/**
 * Text of a spreadsheet export. Meta Leads Center downloads are UTF-16 (tab separated); Excel and
 * Google Sheets write UTF-8, with or without a BOM. The BOM decides; without one it is UTF-8.
 */
export function decodeSpreadsheetText(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  return new TextDecoder(encoding).decode(bytes); // TextDecoder drops the BOM
}

/** Comma, tab or semicolon: whichever appears most (outside quotes) in the first lines. */
export function detectDelimiter(text: string): CsvDelimiter {
  const counts: Record<CsvDelimiter, number> = { ',': 0, '\t': 0, ';': 0 };
  let inQuotes = false;
  let lines = 0;
  for (let i = 0; i < text.length && lines < 10; i++) {
    const ch = text[i] as string;
    if (ch === '"') inQuotes = !inQuotes;
    else if (inQuotes) continue;
    else if (ch === '\n') lines++;
    else if (ch === ',' || ch === '\t' || ch === ';') counts[ch]++;
  }
  if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) return '\t';
  return counts[';'] > counts[','] ? ';' : ',';
}

export interface CsvOptions {
  delimiter?: CsvDelimiter;
  /** Keep blank lines as empty rows, so index + 1 is the row number a spreadsheet shows. */
  keepBlank?: boolean;
}

/**
 * RFC 4180 style CSV parser: quoted fields, "" escapes, embedded commas and line breaks, CRLF / LF / CR
 * line endings, optional UTF-8 BOM. Blank lines are skipped. Cells are returned untrimmed.
 */
export function parseCsv(input: string, options: CsvOptions = {}): string[][] {
  const delimiter = options.delimiter ?? ',';
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let hasContent = false; // false on a blank line

  const endRow = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = '';
    hasContent = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (inQuotes) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else inQuotes = false;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      hasContent = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
      hasContent = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (hasContent || options.keepBlank) endRow();
    } else {
      field += ch;
      hasContent = true;
    }
  }
  if (inQuotes) throw new CsvParseError('UNTERMINATED_QUOTE');
  if (hasContent) endRow();
  return rows;
}

/** Quote a cell, and neutralise spreadsheet formulas (=, +, -, @, tab, CR) to stop CSV injection. */
export function csvCell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
