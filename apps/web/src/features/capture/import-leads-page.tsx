'use client';

import { Download, FileUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ChangeEvent } from 'react';
import {
  CsvParseError,
  LEAD_CSV_TEMPLATE,
  LEAD_IMPORT_FIELDS,
  LEAD_IMPORT_REQUIRED,
  guessLeadMapping,
  leadImportErrorsToCsv,
  parseCsv,
  type LeadImportField,
  type LeadImportMapping,
  type LeadImportSummary,
  type LeadSource,
} from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { ApiClientError } from '../../lib/api/client';
import { useErrorMessage } from '../../lib/use-error-message';
import { downloadTextFile } from '../inventory/download';

/** Mirror of the API's default IMPORT_MAX_BYTES, to fail fast. The API is what really enforces it. */
export const LEAD_IMPORT_CLIENT_MAX_BYTES = 2 * 1024 * 1024;
const PREVIEW_ERRORS = 50;
const CSV_TYPES = ['text/csv', 'text/plain', 'application/vnd.ms-excel', 'application/csv', ''];
/** Sources that make sense for a file someone hands you. Meta and WhatsApp arrive by their own channels. */
const IMPORT_SOURCES: readonly LeadSource[] = [
  'import',
  'partner',
  'referral',
  'walk_in',
  'call',
  'website',
  'manual',
];
const CHECKBOX = 'size-4 shrink-0 accent-[var(--primary)]';

type Step = 'file' | 'mapping' | 'options' | 'preview' | 'done';
const STEPS: readonly Step[] = ['file', 'mapping', 'options', 'preview', 'done'];

const fileReasonOf = (err: unknown): { reason: string; columns: string } | null => {
  if (!(err instanceof ApiClientError) || err.code !== 'IMPORT_FILE_INVALID') return null;
  const d = err.details as { reason?: unknown; columns?: unknown } | undefined;
  return typeof d?.reason === 'string'
    ? { reason: d.reason, columns: Array.isArray(d.columns) ? d.columns.join(', ') : '' }
    : null;
};

export function ImportLeadsPage() {
  const t = useTranslations('capture.import');
  const tCommon = useTranslations('common');
  const tSource = useTranslations('capture.sources');
  const toMessage = useErrorMessage();
  const { api } = useAuth();

  const [step, setStep] = useState<Step>('file');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [sample, setSample] = useState<string[][]>([]);
  const [rowCount, setRowCount] = useState(0);
  const [mapping, setMapping] = useState<LeadImportMapping>({});
  const [source, setSource] = useState<LeadSource>('import');
  const [duplicates, setDuplicates] = useState<'merge' | 'skip'>('merge');
  const [marketing, setMarketing] = useState(false);
  const [whatsapp, setWhatsapp] = useState(false);
  const [consentSource, setConsentSource] = useState('');
  const [autoAssign, setAutoAssign] = useState(true);
  const [result, setResult] = useState<LeadImportSummary | null>(null);

  const fail = (err: unknown) => {
    const file = fileReasonOf(err);
    setError(file ? t(`fileError.${file.reason}`, { columns: file.columns }) : toMessage(err));
  };

  function reset() {
    setStep('file');
    setCsv('');
    setFileName('');
    setHeaders([]);
    setSample([]);
    setRowCount(0);
    setMapping({});
    setResult(null);
    setError(null);
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // picking the same file again must fire a change event
    if (!file) return;
    setError(null);
    if (!(/\.csv$/i.test(file.name) && CSV_TYPES.includes(file.type)))
      return setError(t('errors.notCsv'));
    if (file.size === 0) return setError(t('errors.empty'));
    if (file.size > LEAD_IMPORT_CLIENT_MAX_BYTES) return setError(t('errors.tooLarge'));
    try {
      const text = await file.text();
      const table = parseCsv(text);
      const head = (table[0] ?? []).map((h) => h.trim());
      if (head.length === 0 || head.every((h) => h === '')) return setError(t('errors.empty'));
      if (table.length < 2) return setError(t('errors.noRows'));
      setCsv(text);
      setFileName(file.name);
      setHeaders(head);
      setSample(table.slice(1, 4));
      setRowCount(table.length - 1);
      setMapping(guessLeadMapping(head));
      setStep('mapping');
    } catch (err) {
      setError(err instanceof CsvParseError ? t('errors.malformed') : toMessage(err));
    }
  }

  const body = (dryRun: boolean) => ({
    csv,
    fileName,
    mapping,
    source,
    dryRun,
    duplicates,
    autoAssign,
    ...(marketing || whatsapp
      ? {
          consent: {
            marketing,
            whatsapp,
            ...(consentSource.trim() ? { source: consentSource.trim() } : {}),
          },
        }
      : {}),
  });

  async function run(dryRun: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await api.importLeads(body(dryRun));
      setResult(r);
      setStep(dryRun ? 'preview' : 'done');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  const mappingOk = LEAD_IMPORT_REQUIRED.every((f) => Boolean(mapping[f]));
  const setMap = (field: LeadImportField, value: string) =>
    setMapping((m) => {
      const next = { ...m };
      if (value === '') delete next[field];
      else next[field] = value;
      return next;
    });
  const downloadReport = () =>
    result && downloadTextFile('lead-import-errors.csv', leadImportErrorsToCsv(result.errors));

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>

      <ol className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5" aria-label={t('steps')}>
        {STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            className={`rounded-md border px-2 py-1.5 ${s === step ? 'border-primary font-semibold' : 'text-muted-foreground'}`}
          >
            {t('stepLabel', { n: i + 1, name: t(`stepName.${s}`) })}
          </li>
        ))}
      </ol>

      {error && <Alert tone="error">{error}</Alert>}

      {step === 'file' && (
        <section className="flex flex-col gap-4" aria-labelledby="import-file-heading">
          <h2 id="import-file-heading" className="sr-only">
            {t('stepName.file')}
          </h2>
          <p className="text-sm">{t('intro')}</p>
          <div>
            <Button
              variant="outline"
              onClick={() => downloadTextFile('leads-template.csv', LEAD_CSV_TEMPLATE)}
            >
              <Download aria-hidden="true" />
              {t('template')}
            </Button>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="lead-import-file">{t('file')}</Label>
            <input
              id="lead-import-file"
              type="file"
              accept=".csv,text/csv"
              onChange={onFile}
              className="min-h-10 w-full rounded-md border border-input bg-card text-sm file:me-3 file:min-h-10 file:border-0 file:bg-muted file:px-4 file:text-sm file:font-medium"
            />
            <p className="text-xs text-muted-foreground">{t('fileHint')}</p>
          </div>
        </section>
      )}

      {step === 'mapping' && (
        <section className="flex flex-col gap-4" aria-labelledby="import-map-heading">
          <h2 id="import-map-heading" className="text-lg font-medium">
            {t('mappingTitle')}
          </h2>
          <p className="text-sm">{t('mappingIntro', { name: fileName, count: rowCount })}</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {LEAD_IMPORT_FIELDS.map((field) => (
              <div key={field} className="flex flex-col gap-1.5">
                <Label htmlFor={`map-${field}`}>
                  {t(`fields.${field}`)}
                  {LEAD_IMPORT_REQUIRED.includes(field) ? ` (${tCommon('required')})` : ''}
                </Label>
                <Select
                  id={`map-${field}`}
                  value={mapping[field] ?? ''}
                  onChange={(e) => setMap(field, e.target.value)}
                >
                  <option value="">{t('notMapped')}</option>
                  {[...new Set(headers.filter((h) => h !== ''))].map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </Select>
              </div>
            ))}
          </div>
          {sample.length > 0 && (
            <div
              className="overflow-auto rounded-md border"
              role="region"
              aria-label={t('sample')}
              tabIndex={0}
            >
              <table className="w-full text-start text-sm">
                <caption className="sr-only">{t('sample')}</caption>
                <thead className="border-b bg-muted">
                  <tr>
                    {headers.map((h, i) => (
                      <th
                        key={`${h}-${i}`}
                        scope="col"
                        className="px-3 py-2 text-start font-medium"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {sample.map((r, ri) => (
                    <tr key={ri}>
                      {headers.map((h, i) => (
                        <td key={`${h}-${i}`} className="px-3 py-2 break-all">
                          {r[i] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!mappingOk && <Alert>{t('mappingRequired')}</Alert>}
          <div className="flex justify-between gap-2">
            <Button variant="outline" onClick={reset}>
              {tCommon('back')}
            </Button>
            <Button disabled={!mappingOk} onClick={() => setStep('options')}>
              {t('next')}
            </Button>
          </div>
        </section>
      )}

      {step === 'options' && (
        <section className="flex flex-col gap-4" aria-labelledby="import-options-heading">
          <h2 id="import-options-heading" className="text-lg font-medium">
            {t('optionsTitle')}
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="opt-source">{t('source')}</Label>
              <Select
                id="opt-source"
                value={source}
                onChange={(e) => setSource(e.target.value as LeadSource)}
              >
                {IMPORT_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {tSource(s)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="opt-dup">{t('duplicates')}</Label>
              <Select
                id="opt-dup"
                value={duplicates}
                onChange={(e) => setDuplicates(e.target.value as 'merge' | 'skip')}
              >
                <option value="merge">{t('duplicatesMerge')}</option>
                <option value="skip">{t('duplicatesSkip')}</option>
              </Select>
            </div>
          </div>
          <fieldset className="flex flex-col gap-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{t('consentTitle')}</legend>
            <p className="text-xs text-muted-foreground">{t('consentHint')}</p>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={marketing}
                onChange={(e) => setMarketing(e.target.checked)}
              />
              {t('consentMarketing')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={whatsapp}
                onChange={(e) => setWhatsapp(e.target.checked)}
              />
              {t('consentWhatsapp')}
            </label>
            {(marketing || whatsapp) && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="opt-consent-source">{t('consentSource')}</Label>
                <input
                  id="opt-consent-source"
                  value={consentSource}
                  maxLength={100}
                  onChange={(e) => setConsentSource(e.target.value)}
                  placeholder={t('consentSourcePlaceholder')}
                  className="min-h-10 w-full rounded-md border border-input bg-card px-3 text-sm"
                />
              </div>
            )}
          </fieldset>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className={CHECKBOX}
              checked={autoAssign}
              onChange={(e) => setAutoAssign(e.target.checked)}
            />
            {t('autoAssign')}
          </label>
          <div className="flex justify-between gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setStep('mapping')}>
              {tCommon('back')}
            </Button>
            <Button disabled={busy} onClick={() => run(true)}>
              {busy ? t('checking') : t('check')}
            </Button>
          </div>
        </section>
      )}

      {step === 'preview' && result && (
        <section className="flex flex-col gap-4" aria-labelledby="import-preview-heading">
          <h2 id="import-preview-heading" className="text-lg font-medium">
            {t('previewTitle')}
          </h2>
          <Summary result={result} />
          <ErrorList result={result} onDownload={downloadReport} />
          <div className="flex justify-between gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setStep('options')}>
              {tCommon('back')}
            </Button>
            <Button
              disabled={busy || result.created + result.merged === 0}
              onClick={() => run(false)}
            >
              <FileUp aria-hidden="true" />
              {busy ? t('importing') : t('importRows', { count: result.created + result.merged })}
            </Button>
          </div>
        </section>
      )}

      {step === 'done' && result && (
        <section className="flex flex-col gap-4" aria-labelledby="import-done-heading">
          <h2 id="import-done-heading" className="sr-only">
            {t('stepName.done')}
          </h2>
          <Alert tone="success">
            {t('imported', { created: result.created, merged: result.merged })}
          </Alert>
          <Summary result={result} />
          {result.failed > 0 && (
            <Alert tone="error">{t('failedRows', { count: result.failed })}</Alert>
          )}
          {result.invalid > 0 && (
            <div>
              <Button variant="outline" onClick={downloadReport}>
                <Download aria-hidden="true" />
                {t('downloadReport')}
              </Button>
            </div>
          )}
          <div>
            <Button onClick={reset}>{t('another')}</Button>
          </div>
        </section>
      )}
    </div>
  );
}

function Summary({ result }: { result: LeadImportSummary }) {
  const t = useTranslations('capture.import');
  const cells: Array<[string, number, string]> = [
    [t('total'), result.totalRows, ''],
    [t('created'), result.created, 'text-success'],
    [t('merged'), result.merged, ''],
    [t('skippedRows'), result.skipped, ''],
    [t('invalid'), result.invalid, 'text-destructive'],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 text-center sm:grid-cols-5" data-testid="import-summary">
      {cells.map(([label, value, tone]) => (
        <div key={label} className="rounded-md border p-3">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className={`text-xl font-semibold ${tone}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ErrorList({ result, onDownload }: { result: LeadImportSummary; onDownload: () => void }) {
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
        <table className="w-full text-start text-sm">
          <caption className="sr-only">{t('errorsTitle')}</caption>
          <thead className="sticky top-0 border-b bg-muted">
            <tr>
              {(['row', 'column', 'problem', 'value'] as const).map((k) => (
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
                <td className="px-3 py-2">{t(`fields.${e.column}`)}</td>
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
