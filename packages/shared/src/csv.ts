/** Thrown for a file that cannot be parsed at all (as opposed to a bad row). */
export class CsvParseError extends Error {
  constructor(readonly reason: 'UNTERMINATED_QUOTE') {
    super(reason);
    this.name = 'CsvParseError';
  }
}

/**
 * RFC 4180 style CSV parser: quoted fields, "" escapes, embedded commas and line breaks, CRLF / LF / CR
 * line endings, optional UTF-8 BOM. Blank lines are skipped. Cells are returned untrimmed.
 */
export function parseCsv(input: string): string[][] {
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
    } else if (ch === ',') {
      row.push(field);
      field = '';
      hasContent = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (hasContent) endRow();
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
