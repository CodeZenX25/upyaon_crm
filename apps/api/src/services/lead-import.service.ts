import { Types } from 'mongoose';
import { ERROR_CODES, LEAD_IMPORT_MAX_REPORTED_ERRORS, validateLeadCsv } from '@re-crm/shared';
import type {
  LeadImportBody,
  LeadImportRowError,
  LeadImportSummary,
  Paginated,
  ParsedLeadRow,
} from '@re-crm/shared';
import { getConfig } from '../config';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { NotFoundError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { LeadImportBatchModel } from '../models/lead-import-batch.model';
import type { LeadImportBatchDoc } from '../models/lead-import-batch.model';
import { LeadModel } from '../models/lead.model';
import { ProjectModel } from '../models/project.model';
import { decideOwners } from './assignment-engine';
import type { OwnerDecision } from './assignment-engine';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { saveImportTemplate } from './lead-import-template.service';
import { addToLead, createLeads } from './lead-import.apply';
import type { ImportContext, NewRow } from './lead-import.apply';
import { planImport } from './lead-import.plan';
import type { PlannedRow } from './lead-import.plan';
import { assertAssignable } from './lead.service';

export const LEAD_IMPORT_LIST_CONFIG: ListQueryConfig = {
  sortable: ['createdAt'],
  filterable: { status: { type: 'enum', values: ['running', 'completed', 'failed'] } },
  defaultSort: '-createdAt',
};

const CHUNK = 500;
const MERGE_CONCURRENCY = 8;
const oid = (id: string) => new Types.ObjectId(id);
const isDuplicateKeyError = (e: unknown): boolean => (e as { code?: unknown })?.code === 11000;

type BatchRow = LeadImportBatchDoc & { _id: Types.ObjectId; createdAt?: Date };

function toSummary(doc: BatchRow): LeadImportSummary {
  return {
    batchId: String(doc._id),
    dryRun: false,
    fileName: doc.fileName,
    totalRows: doc.totalRows,
    created: doc.created,
    merged: doc.merged,
    enriched: doc.enriched ?? 0,
    skipped: doc.skipped,
    invalid: doc.invalid,
    invalidPhone: doc.invalidPhone ?? 0,
    warnings: doc.warnings ?? 0,
    failed: doc.failed,
    errors: doc.rowErrors.map((e) => ({ ...e, severity: e.severity ?? 'error' })),
    errorsTruncated: doc.errorsTruncated,
    status: doc.status,
    createdAt: (doc.createdAt ?? doc.startedAt).toISOString(),
  };
}

async function inPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

/** The report: problems first, then the rows that were left alone, in file order. */
function reportOf(errors: LeadImportRowError[], truncated: boolean, plan: PlannedRow[]) {
  const skipped: LeadImportRowError[] = plan.flatMap((p) =>
    p.kind === 'skip'
      ? [{ row: p.row.row, column: 'row', code: p.code, value: '', severity: 'skipped' }]
      : [],
  );
  const all = [...errors, ...skipped];
  return {
    errors: all.slice(0, LEAD_IMPORT_MAX_REPORTED_ERRORS).sort((a, b) => a.row - b.row),
    errorsTruncated: truncated || all.length > LEAD_IMPORT_MAX_REPORTED_ERRORS,
  };
}

/**
 * Import leads from spreadsheet text. `dryRun` validates and counts only and writes nothing; a real
 * run writes a batch record.
 *
 * A row that was imported before is skipped, so importing a file twice changes nothing. A phone that
 * is already known is merged or skipped (`duplicates`), except that a lead without ad attribution
 * gets the file's. Nothing on an existing lead is ever overwritten.
 */
export async function importLeads(
  actor: Actor,
  body: LeadImportBody,
  meta: RequestMeta,
): Promise<LeadImportSummary> {
  requirePermission(actor, 'lead:import');
  const result = validateLeadCsv(body.csv, {
    mapping: body.mapping,
    maxRows: getConfig().IMPORT_MAX_ROWS,
    statusMap: body.statusMap,
    ...(body.headerRow ? { headerRow: body.headerRow } : {}),
  });
  if (result.fatal)
    throw new ValidationError('The import file cannot be used', {
      code: ERROR_CODES.IMPORT_FILE_INVALID,
      details: result.fatal,
    });

  let fixedOwner: Awaited<ReturnType<typeof assertAssignable>> | null = null;
  if (body.ownerId) {
    requirePermission(actor, 'lead:assign');
    fixedOwner = await assertAssignable(actor, body.ownerId);
  }
  if (body.projectId && !(await ProjectModel.exists({ _id: oid(body.projectId) })))
    throw new ValidationError('Project not found', {
      details: [{ path: 'projectId', code: 'not_found' }],
    });

  const plan = await planImport(result.rows, body.duplicates);
  const count = (kind: PlannedRow['kind']) => plan.filter((p) => p.kind === kind).length;
  const report = reportOf(result.errors, result.errorsTruncated, plan);
  const base = {
    fileName: body.fileName,
    totalRows: result.totalRows,
    invalid: result.invalidRows,
    invalidPhone: result.invalidPhoneRows,
    warnings: result.warningRows,
    ...report,
  };

  if (body.dryRun)
    return {
      ...base,
      dryRun: true,
      batchId: null,
      created: count('create'),
      merged: count('merge'),
      enriched: count('enrich'),
      skipped: count('skip'),
      failed: 0,
      status: 'dry_run',
      createdAt: null,
    };

  const batch = await LeadImportBatchModel.create({
    fileName: body.fileName,
    source: body.source,
    status: 'running',
    duplicates: body.duplicates,
    mapping: body.mapping,
    totalRows: result.totalRows,
    invalid: result.invalidRows,
    invalidPhone: result.invalidPhoneRows,
    warnings: result.warningRows,
    rowErrors: report.errors,
    errorsTruncated: report.errorsTruncated,
    startedAt: new Date(),
    createdBy: oid(actor.id),
  });
  const ctx: ImportContext = { body, actorId: actor.id, batchId: batch._id, meta };
  const totals = { created: 0, merged: 0, enriched: 0, skipped: count('skip'), failed: 0 };

  try {
    const leadIdByRow = new Map<number, Types.ObjectId>();
    const fresh = plan.filter((p) => p.kind === 'create');
    // Owners for all new leads at once (one counter bump for round robin).
    const picked: Array<OwnerDecision | null> = fixedOwner
      ? fresh.map(() => ({ ...fixedOwner, via: 'manual' }))
      : body.autoAssign
        ? await decideOwners(
            { source: body.source, projectInterestIds: body.projectId ? [body.projectId] : [] },
            fresh.map((p) => p.row.touch),
          )
        : [];
    const newRows: NewRow[] = fresh.map((p, i) => ({
      row: p.row,
      key: p.key,
      owner: picked[i] ?? null,
    }));

    // 1. New leads, in chunks of one transaction each.
    for (let start = 0; start < newRows.length; start += CHUNK) {
      const chunk = newRows.slice(start, start + CHUNK);
      try {
        for (const [row, id] of await createLeads(ctx, chunk)) leadIdByRow.set(row, id);
        totals.created += chunk.length;
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        // Someone saved one of these people while we were importing. Nothing from the chunk was
        // written: redo it row by row.
        for (const item of chunk) await createOne(ctx, item, leadIdByRow, totals);
      }
    }

    // 2. Rows that add to a lead, in file order per lead.
    const groups = new Map<string, Array<{ p: PlannedRow; row: ParsedLeadRow }>>();
    for (const p of plan) {
      if (p.kind !== 'merge' && p.kind !== 'enrich') continue;
      const target = p.leadId ?? leadIdByRow.get(p.fileRow as number);
      if (!target) {
        totals.failed += 1;
        continue;
      }
      const key = String(target);
      groups.set(key, [...(groups.get(key) ?? []), { p, row: p.row }]);
    }
    await inPool([...groups.entries()], MERGE_CONCURRENCY, async ([targetId, items]) => {
      for (const { p, row } of items) {
        const kind = p.kind as 'merge' | 'enrich';
        try {
          const done = await addToLead(ctx, oid(targetId), row, p.key, kind);
          if (done === 'skipped') totals.skipped += 1;
          else if (done === 'missing') totals.failed += 1;
          else totals[kind === 'merge' ? 'merged' : 'enriched'] += 1;
        } catch {
          totals.failed += 1;
        }
      }
    });

    batch.set({ ...totals, status: 'completed', finishedAt: new Date() });
    await batch.save();
    await recordAudit(
      {
        action: 'lead.imported',
        actorId: actor.id,
        targetType: 'leadimport',
        targetId: String(batch._id),
        metadata: {
          source: body.source,
          totalRows: result.totalRows,
          invalid: result.invalidRows,
          consentConfirmed: Boolean(body.consent?.marketing || body.consent?.whatsapp),
          ...totals,
        },
      },
      meta,
    );
    await saveImportTemplate(actor.id, result.headers, body);
    return toSummary(batch);
  } catch (err) {
    await LeadImportBatchModel.updateOne(
      { _id: batch._id },
      { $set: { ...totals, status: 'failed', finishedAt: new Date() } },
    ).catch(() => undefined);
    throw err;
  }
}

/** One new row after its chunk hit a duplicate: it may exist by now. */
async function createOne(
  ctx: ImportContext,
  item: NewRow,
  leadIdByRow: Map<number, Types.ObjectId>,
  totals: Record<'created' | 'merged' | 'enriched' | 'skipped' | 'failed', number>,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const [planned] = await planImport([item.row], ctx.body.duplicates);
      if (!planned || planned.kind === 'create') {
        const made = await createLeads(ctx, [item]);
        leadIdByRow.set(item.row.row, made.get(item.row.row) as Types.ObjectId);
        totals.created += 1;
      } else if (planned.kind === 'skip') {
        totals.skipped += 1;
        const owner = await LeadModel.findOne({ importKeys: item.key }).select('_id').lean();
        if (owner) leadIdByRow.set(item.row.row, owner._id as Types.ObjectId);
      } else {
        const id = planned.leadId as Types.ObjectId;
        leadIdByRow.set(item.row.row, id);
        const done = await addToLead(ctx, id, item.row, item.key, planned.kind);
        if (done === 'done') totals[planned.kind === 'merge' ? 'merged' : 'enriched'] += 1;
        else totals.skipped += 1;
      }
      return;
    } catch (err) {
      if (!isDuplicateKeyError(err)) break;
    }
  }
  totals.failed += 1;
}

export async function listLeadImports(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<LeadImportSummary>> {
  requirePermission(actor, 'lead:import');
  const query = buildListQuery(params, LEAD_IMPORT_LIST_CONFIG);
  const page = await paginate<LeadImportBatchDoc>(LeadImportBatchModel, query);
  return { ...page, items: (page.items as BatchRow[]).map(toSummary) };
}

export async function getLeadImport(actor: Actor, id: string): Promise<LeadImportSummary> {
  requirePermission(actor, 'lead:import');
  const doc = await LeadImportBatchModel.findById(id);
  if (!doc) throw new NotFoundError('Import not found');
  return toSummary(doc);
}
