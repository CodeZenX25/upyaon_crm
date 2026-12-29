'use client';

import { Download, FileUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  CsvParseError,
  LEAD_CSV_TEMPLATE,
  LEAD_IMPORT_CONSENT_SOURCES,
  LEAD_IMPORT_REQUIRED,
  LEAD_STAGES,
  decodeSpreadsheetText,
  detectHeaderRow,
  guessLeadMapping,
  isBlankRow,
  isMetaExport,
  leadImportErrorsToCsv,
  normalizeHeader,
  normalizeStatus,
  readLeadTable,
  suggestStage,
  type LeadImportField,
  type LeadImportMapping,
  type LeadImportSummary,
  type LeadImportTemplate,
  type LeadSource,
  type LeadStage,
} from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { ApiClientError } from '../../lib/api/client';
import { useErrorMessage } from '../../lib/use-error-message';
import { downloadTextFile } from '../inventory/download';
import { ColumnMapping, HeaderRowPicker } from './import-columns-step';
import { ImportRowReport, ImportSummary } from './import-results';

/** Mirror of the API's default IMPORT_MAX_BYTES, to fail fast. The API is what really enforces it. */
export const LEAD_IMPORT_CLIENT_MAX_BYTES = 8 * 1024 * 1024;
const FILE_TYPES = [
  'text/csv',
  'text/plain',
  'text/tab-separated-values',
  'application/vnd.ms-excel',
  'application/csv',
  '',
];
/** Sources that make sense for a file someone hands you. */
const IMPORT_SOURCES: readonly LeadSource[] = [
  'meta_lead_import',
  'import',
  'partner',
  'referral',
  'walk_in',
  'call',
  'website',
  'manual',
];
const CHECKBOX = 'size-4 shrink-0 accent-[var(--primary)]';
const MAX_STATUS_VALUES = 100;

type Step = 'file' | 'mapping' | 'options' | 'preview' | 'done';
const STEPS: readonly Step[] = ['file', 'mapping', 'options', 'preview', 'done'];
type ConsentSource = (typeof LEAD_IMPORT_CONSENT_SOURCES)[number];

interface Options {
  mapping: LeadImportMapping;
  source: LeadSource;
  duplicates: 'merge' | 'skip';
  consentSource: ConsentSource;
  /** The person's choices in the status table, by normalized value. '' = not mapped. */
  stages: Record<string, LeadStage | ''>;
  autoAssign: boolean;
}

const defaultsFor = (headers: string[]): Options => {
  const meta = isMetaExport(headers);
  return {
    mapping: guessLeadMapping(headers),
    source: meta ? 'meta_lead_import' : 'import',
    duplicates: 'merge',
    consentSource: meta ? 'meta_lead_form' : 'manual_import',
    stages: {},
    autoAssign: true,
  };
};

/** A saved mapping names the headers of the earlier file; match them to this file's spelling. */
function applyTemplate(template: LeadImportTemplate, headers: string[], current: Options): Options {
  const byName = new Map(headers.map((h) => [normalizeHeader(h), h]));
  const mapping: LeadImportMapping = {};
  for (const [field, header] of Object.entries(template.mapping)) {
    const here = header ? byName.get(normalizeHeader(header)) : undefined;
    if (here) mapping[field as LeadImportField] = here;
  }
  return {
    mapping,
    source: template.source,
    duplicates: template.duplicates,
    consentSource:
      LEAD_IMPORT_CONSENT_SOURCES.find((s) => s === template.consentSource) ??
      current.consentSource,
    stages: Object.fromEntries(template.statusMap.map((s) => [normalizeStatus(s.value), s.stage])),
    autoAssign: current.autoAssign,
  };
}

function statusRows(table: string[][], headerRow: number | null, options: Options) {
  const column = options.mapping.status;
  if (headerRow === null || !column) return [];
  const at = (table[headerRow - 1] ?? []).map((h) => h.trim()).indexOf(column);
  const seen = new Map<string, string>();
  for (const cells of table.slice(headerRow)) {
    const value = (cells[at] ?? '').trim();
    const key = normalizeStatus(value);
    if (key && !seen.has(key)) seen.set(key, value.slice(0, 200));
    if (seen.size >= MAX_STATUS_VALUES) break;
  }
  return [...seen].map(([key, value]) => ({
    key,
    value,
    stage: options.stages[key] ?? suggestStage(value) ?? '',
  }));
}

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
  const tStage = useTranslations('leads.stage');
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();

  const [step, setStep] = useState<Step>('file');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [table, setTable] = useState<string[][]>([]);
  const [headerRow, setHeaderRow] = useState<number | null>(null);
  const [options, setOptions] = useState<Options>(() => defaultsFor([]));
  // Consent is confirmed for each file and never remembered.
  const [confirmed, setConfirmed] = useState(false);
  const [whatsapp, setWhatsapp] = useState(false);
  const [template, setTemplate] = useState<LeadImportTemplate | null>(null);
  const [usedTemplate, setUsedTemplate] = useState(false);
  const [result, setResult] = useState<LeadImportSummary | null>(null);
  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  });

  const headers = useMemo(
    () => (headerRow === null ? [] : (table[headerRow - 1] ?? []).map((h) => h.trim())),
    [table, headerRow],
  );
  const meta = isMetaExport(headers);
  const dataRows = useMemo(
    () => (headerRow === null ? [] : table.slice(headerRow).filter((r) => !isBlankRow(r))),
    [table, headerRow],
  );
  const statuses = useMemo(
    () => statusRows(table, headerRow, options),
    [table, headerRow, options],
  );

  useEffect(() => {
    if (headers.length === 0) return;
    let current = true;
    apiRef.current
      .matchImportTemplate(headers)
      // Only a convenience: without it the guessed mapping is used.
      .then((r) => current && setTemplate(r.template))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [headers]);

  const fail = (err: unknown) => {
    const file = fileReasonOf(err);
    setError(file ? t(`fileError.${file.reason}`, { columns: file.columns }) : toMessage(err));
  };

  function chooseHeader(rows: string[][], row: number | null) {
    setHeaderRow(row);
    setTemplate(null);
    setUsedTemplate(false);
    setOptions(defaultsFor(row === null ? [] : (rows[row - 1] ?? []).map((h) => h.trim())));
  }

  function reset() {
    setStep('file');
    setCsv('');
    setFileName('');
    setTable([]);
    chooseHeader([], null);
    setConfirmed(false);
    setWhatsapp(false);
    setResult(null);
    setError(null);
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // picking the same file again must fire a change event
    if (!file) return;
    setError(null);
    if (!(/\.(csv|tsv|txt)$/i.test(file.name) && FILE_TYPES.includes(file.type)))
      return setError(t('errors.notCsv'));
    if (file.size === 0) return setError(t('errors.empty'));
    if (file.size > 2 * LEAD_IMPORT_CLIENT_MAX_BYTES) return setError(t('errors.tooLarge'));
    try {
      const text = decodeSpreadsheetText(new Uint8Array(await file.arrayBuffer()));
      // What travels is UTF-8 inside JSON, whatever the file's own encoding was.
      if (new Blob([JSON.stringify(text)]).size > LEAD_IMPORT_CLIENT_MAX_BYTES)
        return setError(t('errors.tooLarge'));
      const rows = readLeadTable(text);
      if (rows.length === 0) return setError(t('errors.empty'));
      if (rows.length < 2) return setError(t('errors.noRows'));
      setCsv(text);
      setFileName(file.name);
      setTable(rows);
      setConfirmed(false);
      setWhatsapp(false);
      chooseHeader(rows, detectHeaderRow(rows));
      setStep('mapping');
    } catch (err) {
      setError(err instanceof CsvParseError ? t('errors.malformed') : toMessage(err));
    }
  }

  async function run(dryRun: boolean, chosen: Options = options) {
    setBusy(true);
    setError(null);
    try {
      const statusMap = statusRows(table, headerRow, chosen).flatMap((s) =>
        s.stage ? [{ value: s.value, stage: s.stage }] : [],
      );
      const r = await api.importLeads({
        csv,
        fileName,
        mapping: chosen.mapping,
        headerRow: headerRow ?? undefined,
        statusMap,
        source: chosen.source,
        dryRun,
        duplicates: chosen.duplicates,
        autoAssign: chosen.autoAssign,
        consent: { marketing: confirmed, whatsapp, source: chosen.consentSource },
      });
      setResult(r);
      setStep(dryRun ? 'preview' : 'done');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  function useSaved() {
    if (!template) return;
    const next = applyTemplate(template, headers, options);
    setOptions(next);
    setUsedTemplate(true);
    void run(true, next);
  }

  const set = <K extends keyof Options>(key: K, value: Options[K]) =>
    setOptions((o) => ({ ...o, [key]: value }));
  const setMap = (field: LeadImportField, value: string) =>
    setOptions((o) => {
      const mapping = { ...o.mapping };
      if (value === '') delete mapping[field];
      else mapping[field] = value;
      return { ...o, mapping };
    });
  const mappingOk =
    headerRow !== null && LEAD_IMPORT_REQUIRED.every((f) => Boolean(options.mapping[f]));
  const importable = result ? result.created + result.merged + result.enriched : 0;
  const downloadReport = () =>
    result && downloadTextFile('lead-import-errors.csv', leadImportErrorsToCsv(result.errors));

  const consentFields = (
    <fieldset className="flex flex-col gap-2 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">{t('consentTitle')}</legend>
      <p className="text-xs text-muted-foreground">{t('consentHint')}</p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className={CHECKBOX}
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        {t('consentConfirm')}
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
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="opt-consent-source">{t('consentSource')}</Label>
        <Select
          id="opt-consent-source"
          value={options.consentSource}
          onChange={(e) => set('consentSource', e.target.value as ConsentSource)}
        >
          {LEAD_IMPORT_CONSENT_SOURCES.map((s) => (
            <option key={s} value={s}>
              {t(`consentSources.${s}`)}
            </option>
          ))}
        </Select>
      </div>
    </fieldset>
  );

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
              accept=".csv,.tsv,.txt,text/csv"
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
          <p className="text-sm">{t('mappingIntro', { name: fileName, count: dataRows.length })}</p>
          {headerRow === null && <Alert tone="error">{t('noHeader')}</Alert>}
          <HeaderRowPicker
            table={table}
            value={headerRow}
            onChange={(r) => chooseHeader(table, r)}
          />
          {headerRow !== null && (
            <>
              {meta && <Alert>{t('metaDetected')}</Alert>}
              {template && (
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary p-3">
                  <p className="text-sm">{t('savedFound')}</p>
                  <Button disabled={busy} onClick={useSaved}>
                    {t('useSaved')}
                  </Button>
                </div>
              )}
              <ColumnMapping
                headers={headers}
                mapping={options.mapping}
                meta={meta}
                onChange={setMap}
              />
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
                        <th key={i} scope="col" className="px-3 py-2 text-start font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {dataRows.slice(0, 3).map((r, ri) => (
                      <tr key={ri}>
                        {headers.map((_, i) => (
                          <td key={i} className="min-w-32 px-3 py-2 break-words">
                            {r[i] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!mappingOk && <Alert>{t('mappingRequired')}</Alert>}
            </>
          )}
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
                value={options.source}
                onChange={(e) => set('source', e.target.value as LeadSource)}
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
                value={options.duplicates}
                onChange={(e) => set('duplicates', e.target.value as 'merge' | 'skip')}
              >
                <option value="merge">{t('duplicatesMerge')}</option>
                <option value="skip">{t('duplicatesSkip')}</option>
              </Select>
            </div>
          </div>
          {statuses.length > 0 && (
            <fieldset className="flex flex-col gap-2 rounded-md border p-3">
              <legend className="px-1 text-sm font-medium">{t('statusTitle')}</legend>
              <p className="text-xs text-muted-foreground">{t('statusHint')}</p>
              {statuses.map((s, i) => (
                <div key={s.key} className="grid grid-cols-1 items-center gap-2 sm:grid-cols-2">
                  <label htmlFor={`status-${i}`} className="text-sm break-words">
                    {s.value}
                  </label>
                  <Select
                    id={`status-${i}`}
                    value={s.stage}
                    onChange={(e) =>
                      set('stages', {
                        ...options.stages,
                        [s.key]: e.target.value as LeadStage | '',
                      })
                    }
                  >
                    <option value="">{t('statusUnmapped')}</option>
                    {LEAD_STAGES.map((stage) => (
                      <option key={stage} value={stage}>
                        {tStage(stage)}
                      </option>
                    ))}
                  </Select>
                </div>
              ))}
            </fieldset>
          )}
          {consentFields}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className={CHECKBOX}
              checked={options.autoAssign}
              onChange={(e) => set('autoAssign', e.target.checked)}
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
          <ImportSummary result={result} />
          <ImportRowReport result={result} onDownload={downloadReport} />
          {/* The one-click path skipped the Options step, so ask here. */}
          {usedTemplate && consentFields}
          <div className="flex justify-between gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setStep('options')}>
              {tCommon('back')}
            </Button>
            <Button disabled={busy || importable === 0} onClick={() => run(false)}>
              <FileUp aria-hidden="true" />
              {busy ? t('importing') : t('importRows', { count: importable })}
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
          <ImportSummary result={result} />
          {result.failed > 0 && (
            <Alert tone="error">{t('failedRows', { count: result.failed })}</Alert>
          )}
          {result.errors.length > 0 && (
            <div>
              <Button variant="outline" onClick={downloadReport}>
                <Download aria-hidden="true" />
                {t('downloadReport')}
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={reset}>{t('another')}</Button>
            {can('lead:read') && (
              <Link href="/leads" className="text-sm font-medium underline">
                {t('viewLeads')}
              </Link>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
