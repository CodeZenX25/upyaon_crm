'use client';

import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { LeadImportSummary } from '@re-crm/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';

const PREVIEW_ERRORS = 50;

export function ImportSummary({ result }: { result: LeadImportSummary }) {
  const t = useTranslations('capture.import');
  const cells: Array<[string, number, string]> = [
    [t('total'), result.totalRows, ''],
    [t('created'), result.created, 'text-success'],
    [t('merged'), result.merged, ''],
    [t('enriched'), result.enriched, ''],
    [t('invalid'), result.invalid, 'text-destructive'],
    [t('invalidPhone'), result.invalidPhone, 'text-destructive'],
    [t('skippedRows'), result.skipped, ''],
    [t('warnings'), result.warnings, ''],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4" data-testid="import-summary">
      {cells.map(([label, value, tone]) => (
        <div key={label} className="rounded-md border p-3">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className={`text-xl font-semibold ${tone}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ImportRowReport({
  result,
  onDownload,
}: {
  result: LeadImportSummary;
  onDownload: () => void;
}) {
  const t = useTranslations('capture.import');
  if (result.errors.length === 0) return <Alert tone="success">{t('noErrors')}</Alert>;
  const shown = result.errors.slice(0, PREVIEW_ERRORS);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{t('errorsTitle')}</h3>
        <Button variant="outline" size="sm" onClick={onDownload}>
          <Download aria-hidden="true" />
          {t('downloadReport')}
        </Button>
      </div>
      <div
        className="max-h-64 overflow-auto rounded-md border"
        role="region"
        aria-label={t('errorsTitle')}
        tabIndex={0}
      >
        <table className="w-full min-w-[36rem] text-start text-sm">
          <caption className="sr-only">{t('errorsTitle')}</caption>
          <thead className="sticky top-0 border-b bg-muted">
            <tr>
              {(['row', 'column', 'result', 'problem', 'value'] as const).map((k) => (
                <th key={k} scope="col" className="px-3 py-2 text-start font-medium">
                  {t(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {shown.map((e, i) => (
              <tr key={`${e.row}-${e.column}-${i}`}>
                <td className="px-3 py-2">{e.row}</td>
                <td className="px-3 py-2">
                  {e.column === 'row' ? t('wholeRow') : t(`fields.${e.column}`)}
                </td>
                <td className="px-3 py-2">{t(`severity.${e.severity}`)}</td>
                <td className="px-3 py-2">{t(`error.${e.code}`)}</td>
                <td className="px-3 py-2 break-all">{e.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(result.errors.length > shown.length || result.errorsTruncated) && (
        <p className="text-xs text-muted-foreground">
          {result.errorsTruncated
            ? t('truncated', { shown: shown.length, max: result.errors.length })
            : t('showingFirst', { shown: shown.length, total: result.errors.length })}
        </p>
      )}
    </div>
  );
}
