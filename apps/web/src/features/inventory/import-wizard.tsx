'use client';

import { Download, FileUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState, type ChangeEvent } from 'react';
import {
  UNIT_CSV_COLUMNS,
  UNIT_CSV_REQUIRED,
  UNIT_CSV_TEMPLATE,
  importErrorsToCsv,
  type ImportResult,
} from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Label } from '../../components/ui/label';
import { ApiClientError } from '../../lib/api/client';
import { useErrorMessage } from '../../lib/use-error-message';
import { downloadTextFile } from './download';

/** Mirror of the API's default IMPORT_MAX_BYTES, to fail fast. The API is what really enforces it. */
export const IMPORT_CLIENT_MAX_BYTES = 2 * 1024 * 1024;
const PREVIEW_ERRORS = 50;
const CSV_TYPES = ['text/csv', 'text/plain', 'application/vnd.ms-excel', 'application/csv', ''];

type Step = 'choose' | 'checking' | 'preview' | 'importing' | 'done';

interface FileReason {
  reason: string;
  columns?: string[];
}
const fileReasonOf = (err: unknown): FileReason | null => {
  if (!(err instanceof ApiClientError) || err.code !== 'IMPORT_FILE_INVALID') return null;
  const d = err.details as { reason?: unknown; columns?: unknown } | undefined;
  return typeof d?.reason === 'string'
    ? { reason: d.reason, columns: Array.isArray(d.columns) ? (d.columns as string[]) : undefined }
    : null;
};

/**
 * Three steps: choose a CSV, preview what the server found (nothing is written yet), import.
 * The preview is the server's own dry run, so what you see is exactly what will happen.
 */
export function ImportWizard({
  open,
  onOpenChange,
  projectId,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  onImported: () => void;
}) {
  const t = useTranslations('inventory.import');
  const tFields = useTranslations('inventory.fields');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const inputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>('choose');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const close = (next: boolean) => {
    if (step === 'checking' || step === 'importing') return;
    if (!next && step === 'done') onImported();
    onOpenChange(next);
  };

  const fail = (err: unknown) => {
    const file = fileReasonOf(err);
    setError(
      file
        ? t(`fileError.${file.reason}`, { columns: (file.columns ?? []).join(', ') })
        : toMessage(err),
    );
  };

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // picking the same file again must fire a change event
    if (!file) return;
    setError(null);
    const looksCsv = /\.csv$/i.test(file.name) && CSV_TYPES.includes(file.type);
    if (!looksCsv) return setError(t('errors.notCsv'));
    if (file.size === 0) return setError(t('errors.empty'));
    if (file.size > IMPORT_CLIENT_MAX_BYTES) return setError(t('errors.tooLarge'));

    setStep('checking');
    try {
      const text = await file.text();
      const dry = await api.importUnits(projectId, text, true);
      setCsv(text);
      setFileName(file.name);
      setResult(dry);
      setStep('preview');
    } catch (err) {
      fail(err);
      setStep('choose');
    }
  }

  async function runImport() {
    setStep('importing');
    setError(null);
    try {
      setResult(await api.importUnits(projectId, csv, false));
      setStep('done');
    } catch (err) {
      fail(err);
      setStep('preview');
    }
  }

  const reset = () => {
    setStep('choose');
    setCsv('');
    setFileName('');
    setResult(null);
    setError(null);
  };

  const downloadReport = () =>
    result && downloadTextFile('unit-import-errors.csv', importErrorsToCsv(result.errors));

  const columnLabel = (c: string) => (c === 'row' ? t('row') : tFields.has(c) ? tFields(c) : c);

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {t(`step.${step === 'importing' ? 'preview' : step === 'checking' ? 'choose' : step}`)}
          </DialogDescription>
        </DialogHeader>

        <ol className="mb-4 flex gap-2 text-xs" aria-label={t('steps')}>
          {(['choose', 'preview', 'done'] as const).map((s, i) => {
            const current =
              s === step ||
              (s === 'choose' && step === 'checking') ||
              (s === 'preview' && step === 'importing');
            return (
              <li
                key={s}
                aria-current={current ? 'step' : undefined}
                className={`flex-1 rounded-md border px-2 py-1.5 ${current ? 'border-primary font-semibold' : 'text-muted-foreground'}`}
              >
                {t('stepLabel', { n: i + 1, name: t(`stepName.${s}`) })}
              </li>
            );
          })}
        </ol>

        {error && (
          <Alert tone="error" className="mb-4">
            {error}
          </Alert>
        )}

        {(step === 'choose' || step === 'checking') && (
          <div className="flex flex-col gap-4">
            <p className="text-sm">{t('intro')}</p>
            <div className="rounded-md border p-3 text-sm">
              <p className="mb-2 font-medium">{t('columnsTitle')}</p>
              <ul className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                {UNIT_CSV_COLUMNS.map((c) => (
                  <li key={c}>
                    <span className="font-medium">{c}</span>
                    {' · '}
                    {tFields(c)}
                    {UNIT_CSV_REQUIRED.includes(c) ? ` (${tCommon('required')})` : ''}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-muted-foreground">{t('rules')}</p>
            </div>
            <div>
              <Button
                variant="outline"
                onClick={() => downloadTextFile('units-template.csv', UNIT_CSV_TEMPLATE)}
              >
                <Download aria-hidden="true" />
                {t('template')}
              </Button>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="import-file">{t('file')}</Label>
              <input
                ref={inputRef}
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                disabled={step === 'checking'}
                onChange={onFile}
                className="min-h-10 w-full rounded-md border border-input bg-card text-sm file:me-3 file:min-h-10 file:border-0 file:bg-muted file:px-4 file:text-sm file:font-medium"
              />
              <p className="text-xs text-muted-foreground">{t('fileHint')}</p>
            </div>
            {step === 'checking' && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('checking')}
              </p>
            )}
          </div>
        )}

        {(step === 'preview' || step === 'importing') && result && (
          <div className="flex flex-col gap-4">
            <p className="text-sm">{t('previewFile', { name: fileName })}</p>
            <dl className="grid grid-cols-3 gap-2 text-center" data-testid="import-summary">
              <div className="rounded-md border p-3">
                <dt className="text-xs text-muted-foreground">{t('total')}</dt>
                <dd className="text-xl font-semibold">{result.totalRows}</dd>
              </div>
              <div className="rounded-md border p-3">
                <dt className="text-xs text-muted-foreground">{t('valid')}</dt>
                <dd className="text-xl font-semibold text-success">{result.validRows}</dd>
              </div>
              <div className="rounded-md border p-3">
                <dt className="text-xs text-muted-foreground">{t('invalid')}</dt>
                <dd className="text-xl font-semibold text-destructive">{result.invalidRows}</dd>
              </div>
            </dl>
            {result.ignoredColumns.length > 0 && (
              <Alert>{t('ignored', { columns: result.ignoredColumns.join(', ') })}</Alert>
            )}
            <ErrorList result={result} columnLabel={columnLabel} onDownload={downloadReport} />
          </div>
        )}

        {step === 'done' && result && (
          <div className="flex flex-col gap-4">
            <Alert tone="success">{t('imported', { count: result.created })}</Alert>
            {result.invalidRows > 0 && (
              <>
                <p className="text-sm">{t('skipped', { count: result.invalidRows })}</p>
                <div>
                  <Button variant="outline" onClick={downloadReport}>
                    <Download aria-hidden="true" />
                    {t('downloadReport')}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        <DialogFooter>
          {step === 'done' ? (
            <>
              <Button variant="outline" onClick={reset}>
                {t('another')}
              </Button>
              <Button onClick={() => close(false)}>{t('finish')}</Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={step === 'importing'}
                onClick={() => (step === 'preview' ? reset() : close(false))}
              >
                {step === 'preview' ? tCommon('back') : tCommon('cancel')}
              </Button>
              {(step === 'preview' || step === 'importing') && result && (
                <Button
                  disabled={step === 'importing' || result.validRows === 0}
                  onClick={runImport}
                >
                  <FileUp aria-hidden="true" />
                  {step === 'importing'
                    ? t('importing')
                    : t('importRows', { count: result.validRows })}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ErrorList({
  result,
  columnLabel,
  onDownload,
}: {
  result: ImportResult;
  columnLabel: (c: string) => string;
  onDownload: () => void;
}) {
  const t = useTranslations('inventory.import');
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
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('row')}
              </th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('column')}
              </th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('problem')}
              </th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('value')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {shown.map((e, i) => (
              <tr key={`${e.row}-${e.column}-${i}`}>
                <td className="px-3 py-2">{e.row}</td>
                <td className="px-3 py-2">{columnLabel(e.column)}</td>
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
