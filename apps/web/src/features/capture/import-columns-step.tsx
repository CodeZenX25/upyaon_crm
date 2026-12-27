'use client';

import { useTranslations } from 'next-intl';
import {
  LEAD_IMPORT_BASE_FIELDS,
  LEAD_IMPORT_META_FIELDS,
  LEAD_IMPORT_REQUIRED,
  isBlankRow,
  type LeadImportField,
  type LeadImportMapping,
} from '@re-crm/shared';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';

const HEADER_CHOICES = 30;

export function HeaderRowPicker({
  table,
  value,
  onChange,
}: {
  table: string[][];
  value: number | null;
  onChange: (row: number) => void;
}) {
  const t = useTranslations('capture.import');
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="import-header-row">{t('headerRow')}</Label>
      <Select
        id="import-header-row"
        value={value ?? ''}
        onChange={(e) => e.target.value && onChange(Number(e.target.value))}
      >
        {value === null && <option value="">{t('chooseRow')}</option>}
        {table.slice(0, HEADER_CHOICES).map((cells, i) =>
          isBlankRow(cells) ? null : (
            <option key={i} value={i + 1}>
              {t('rowOption', {
                n: i + 1,
                cells: cells
                  .filter((c) => c.trim())
                  .join(', ')
                  .slice(0, 80),
              })}
            </option>
          ),
        )}
      </Select>
    </div>
  );
}

export function ColumnMapping({
  headers,
  mapping,
  meta,
  onChange,
}: {
  headers: string[];
  mapping: LeadImportMapping;
  meta: boolean;
  onChange: (field: LeadImportField, header: string) => void;
}) {
  const t = useTranslations('capture.import');
  const tCommon = useTranslations('common');
  const choices = [...new Set(headers.filter((h) => h !== ''))];
  const mapped = new Set(Object.values(mapping));
  const kept = choices.filter((h) => !mapped.has(h));
  const select = (field: LeadImportField) => (
    <div key={field} className="flex flex-col gap-1.5">
      <Label htmlFor={`map-${field}`}>
        {t(`fields.${field}`)}
        {LEAD_IMPORT_REQUIRED.includes(field) ? ` (${tCommon('required')})` : ''}
      </Label>
      <Select
        id={`map-${field}`}
        value={mapping[field] ?? ''}
        onChange={(e) => onChange(field, e.target.value)}
      >
        <option value="">{t('notMapped')}</option>
        {choices.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </Select>
    </div>
  );
  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {LEAD_IMPORT_BASE_FIELDS.map(select)}
      </div>
      {meta && (
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">{t('adColumns')}</summary>
          <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {LEAD_IMPORT_META_FIELDS.map(select)}
          </div>
        </details>
      )}
      {kept.length > 0 && (
        <p className="text-sm break-words" data-testid="kept-columns">
          {t('kept', { columns: kept.join(', ') })}
        </p>
      )}
    </>
  );
}
