import { Types } from 'mongoose';
import { ERROR_CODES, validateLeadCsv } from '@re-crm/shared';
import type {
  CreateLeadBody,
  LeadImportBody,
  LeadImportSummary,
  Paginated,
  ParsedLeadRow,
} from '@re-crm/shared';
import { getConfig } from '../config';
import { createDomainEvent } from '../events/domain-event';
import { publishDomainEvent } from '../events/outbox';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { NotFoundError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadImportBatchModel } from '../models/lead-import-batch.model';
import type { LeadImportBatchDoc } from '../models/lead-import-batch.model';
import { LeadModel } from '../models/lead.model';
import { ProjectModel } from '../models/project.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { pickAssignees } from './assignment.service';
import type { Assignee } from './assignment.service';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { leadDestinations } from './lead-events';
import { buildTouch, mergeDuplicateSubmission } from './lead-merge';
import { assertAssignable, createLeadCore } from './lead.service';

export const LEAD_IMPORT_LIST_CONFIG: ListQueryConfig = {
  sortable: ['createdAt'],
  filterable: { status: { type: 'enum', values: ['running', 'completed', 'failed'] } },
  defaultSort: '-createdAt',
};

const CHUNK = 500;
const MERGE_CONCURRENCY = 8;
const LOOKUP_CHUNK = 1000;
const oid = (id: string) => new Types.ObjectId(id);
const isDuplicateKeyError = (e: unknown): boolean => (e as { code?: unknown })?.code === 11000;
const nameKeyOf = (name: string) => name.trim().toLowerCase();

type BatchRow = LeadImportBatchDoc & { _id: Types.ObjectId; createdAt?: Date };

function toSummary(doc: BatchRow): LeadImportSummary {
  return {
    batchId: String(doc._id),
    dryRun: false,
    fileName: doc.fileName,
    totalRows: doc.totalRows,
    created: doc.created,
    merged: doc.merged,
    skipped: doc.skipped,
    invalid: doc.invalid,
    failed: doc.failed,
    errors: doc.rowErrors,
    errorsTruncated: doc.errorsTruncated,
    status: doc.status,
    createdAt: (doc.createdAt ?? doc.startedAt).toISOString(),
  };
}

/** One CSV row as the create body the Step 6 engine understands. */
function rowToInput(row: ParsedLeadRow, body: LeadImportBody): CreateLeadBody {
  return {
    name: row.name,
    phones: row.phones,
    emails: row.emails,
    source: body.source,
    sourceDetail: row.sourceDetail ?? `Import: ${body.fileName}`.slice(0, 200),
    projectInterestIds: body.projectId ? [body.projectId] : [],
    budgetMin: row.budgetMin,
    budgetMax: row.budgetMax,
    locationPreference: row.locationPreference,
    flatSize: row.flatSize,
    purpose: row.purpose,
    timeline: row.timeline,
    paymentMode: row.paymentMode,
    tags: row.tags,
    ...(body.consent ? { consent: body.consent } : {}),
    autoAssign: body.autoAssign,
  };
}

/** Existing (not merged, not deleted) lead per phone, in a few big queries instead of one per row. */
async function lookupExisting(phones: string[]): Promise<Map<string, Types.ObjectId>> {
  const found = new Map<string, Types.ObjectId>();
  for (let i = 0; i < phones.length; i += LOOKUP_CHUNK) {
    const slice = phones.slice(i, i + LOOKUP_CHUNK);
    const leads = await LeadModel.find({ phoneKeys: { $in: slice }, mergedInto: null })
      .select('_id phoneKeys')
      .lean();
    for (const l of leads)
      for (const k of l.phoneKeys) if (!found.has(k)) found.set(k, l._id as Types.ObjectId);
  }
  return found;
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

/**
 * Import leads from CSV text. `dryRun` validates and counts only; a real run writes a batch record.
 *
 * Duplicates (a phone already on a lead, or repeated earlier in the file) go through the Step 6
 * dedupe: `merge` folds the row's new facts into the existing lead (a touchpoint and a note are
 * added, nothing is overwritten), `skip` leaves it alone. Bad rows are reported, never half-saved.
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

  // Classify every valid row: new lead, duplicate of a stored lead, or duplicate of an earlier row.
  const existing = await lookupExisting([
    ...new Set(result.rows.flatMap((r) => r.phones.map((p) => p.e164))),
  ]);
  const existingFor = (r: ParsedLeadRow): Types.ObjectId | null => {
    for (const p of r.phones) {
      const id = existing.get(p.e164);
      if (id) return id;
    }
    return null;
  };
  const fresh: ParsedLeadRow[] = [];
  const dupes: ParsedLeadRow[] = [];
  for (const r of result.rows) {
    if (r.duplicateOfRow === null && existingFor(r) === null) fresh.push(r);
    else dupes.push(r);
  }

  const base = {
    dryRun: body.dryRun,
    fileName: body.fileName,
    totalRows: result.totalRows,
    invalid: result.invalidRows,
    errors: result.errors,
    errorsTruncated: result.errorsTruncated,
  };
  const skipping = body.duplicates === 'skip';

  if (body.dryRun)
    return {
      ...base,
      batchId: null,
      created: fresh.length,
      merged: skipping ? 0 : dupes.length,
      skipped: skipping ? dupes.length : 0,
      failed: 0,
      status: 'dry_run',
      createdAt: null,
    };

  const startedAt = new Date();
  const batch = await LeadImportBatchModel.create({
    fileName: body.fileName,
    source: body.source,
    status: 'running',
    duplicates: body.duplicates,
    mapping: body.mapping,
    totalRows: result.totalRows,
    invalid: result.invalidRows,
    rowErrors: result.errors,
    errorsTruncated: result.errorsTruncated,
    startedAt,
    createdBy: oid(actor.id),
  });

  let created = 0;
  let merged = 0;
  let failed = 0;
  const leadIdByRow = new Map<number, Types.ObjectId>();

  try {
    // Owners for all new leads at once (one counter bump for round robin).
    const owners: Array<Assignee | null> =
      fixedOwner || !body.autoAssign
        ? fresh.map(() => null)
        : await pickAssignees(
            { source: body.source, projectInterestIds: body.projectId ? [body.projectId] : [] },
            fresh.length,
          );
    const ownerOf = (i: number) =>
      fixedOwner
        ? { ownerId: fixedOwner.ownerId, teamId: fixedOwner.teamId, via: 'manual' }
        : owners[i]
          ? {
              ownerId: (owners[i] as Assignee).ownerId,
              teamId: (owners[i] as Assignee).teamId,
              via: (owners[i] as Assignee).via,
            }
          : null;

    // 1. New leads, in chunks: three bulk inserts per transaction.
    for (let start = 0; start < fresh.length; start += CHUNK) {
      const rows = fresh.slice(start, start + CHUNK);
      try {
        await withTransaction(async (tx) => {
          const now = new Date();
          const docs = rows.map((r, i) => {
            const owner = ownerOf(start + i);
            const primary =
              r.phones.find((p) => p.primary) ?? (r.phones[0] as (typeof r.phones)[0]);
            return {
              _id: new Types.ObjectId(),
              name: r.name,
              nameKey: nameKeyOf(r.name),
              phones: r.phones.map((p) => ({
                e164: p.e164,
                primary: p.e164 === primary.e164,
                suspicious: p.suspicious,
                verified: false,
              })),
              primaryPhone: primary.e164,
              phoneKeys: r.phones.map((p) => p.e164),
              emails: r.emails,
              source: body.source,
              sourceDetail: r.sourceDetail ?? `Import: ${body.fileName}`.slice(0, 200),
              stage: 'new' as const,
              stageEnteredAt: now,
              ownerId: owner?.ownerId ?? null,
              teamId: owner?.teamId ?? null,
              assignedAt: owner ? now : null,
              projectInterestIds: body.projectId ? [oid(body.projectId)] : [],
              budgetMin: r.budgetMin,
              budgetMax: r.budgetMax,
              locationPreference: r.locationPreference,
              flatSize: r.flatSize,
              purpose: r.purpose,
              timeline: r.timeline,
              paymentMode: r.paymentMode,
              tags: r.tags,
              consent: body.consent
                ? {
                    marketing: body.consent.marketing ?? false,
                    whatsapp: body.consent.whatsapp ?? false,
                    timestamp: now,
                    source: body.consent.source ?? null,
                  }
                : { marketing: false, whatsapp: false, timestamp: null, source: null },
              createdBy: oid(actor.id),
              importBatchId: batch._id,
            };
          });
          await LeadModel.insertMany(docs, { session: tx.session, ordered: true });
          const touch = buildTouch(body.source, undefined, now);
          await LeadAttributionModel.insertMany(
            docs.map((d) => ({
              leadId: d._id,
              firstTouch: touch,
              lastTouch: touch,
              touchpoints: [touch],
            })),
            { session: tx.session, ordered: true },
          );
          await StageHistoryModel.insertMany(
            docs.map((d) => ({
              leadId: d._id,
              from: null,
              to: 'new',
              actorId: oid(actor.id),
              at: now,
              durationMs: null,
              lostReason: null,
              note: null,
            })),
            { session: tx.session, ordered: true },
          );
          // Domain events: cheap unless a destination (e.g. Meta CAPI) needs an outbox row.
          for (const d of docs) {
            await publishDomainEvent(
              tx,
              createDomainEvent({
                type: 'lead.created',
                aggregateType: 'lead',
                aggregateId: String(d._id),
                payload: { leadId: String(d._id), source: body.source },
                actorId: actor.id,
                correlationId: meta.requestId,
              }),
              {
                destinations: leadDestinations({
                  consentMarketing: d.consent.marketing,
                  isMetaLead: body.source === 'meta_lead_ad',
                }),
              },
            );
          }
          docs.forEach((d, i) => leadIdByRow.set((rows[i] as ParsedLeadRow).row, d._id));
        });
        created += rows.length;
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        // Someone created one of these phones while we were importing. Nothing from the chunk was
        // saved: redo it row by row through the normal create-or-merge path.
        for (const [i, r] of rows.entries()) {
          try {
            const owner = ownerOf(start + i);
            const res = await createLeadCore(
              { actorId: actor.id, viewer: actor },
              rowToInput(r, body),
              meta,
              { resolveOwner: async () => owner },
            );
            if (res.lead) {
              leadIdByRow.set(r.row, oid(res.lead.id));
              await LeadModel.updateOne(
                { _id: oid(res.lead.id) },
                { $set: { importBatchId: batch._id } },
              );
            }
            if (res.duplicate) merged += 1;
            else created += 1;
          } catch {
            failed += 1;
          }
        }
      }
    }

    // 2. Duplicates: merge into the lead they belong to, or leave them alone.
    if (!skipping) {
      const groups = new Map<string, ParsedLeadRow[]>();
      const unresolved: ParsedLeadRow[] = [];
      for (const r of dupes) {
        const target =
          existingFor(r) ??
          (r.duplicateOfRow !== null ? leadIdByRow.get(r.duplicateOfRow) : undefined);
        if (!target) {
          unresolved.push(r);
          continue;
        }
        const key = String(target);
        groups.set(key, [...(groups.get(key) ?? []), r]);
      }
      failed += unresolved.length;
      await inPool([...groups.entries()], MERGE_CONCURRENCY, async ([targetId, rows]) => {
        for (const r of rows) {
          try {
            const res = await mergeDuplicateSubmission(
              { actorId: actor.id, viewer: null },
              oid(targetId),
              rowToInput(r, body),
              meta,
              { audit: false },
            );
            if (res) merged += 1;
            else failed += 1;
          } catch {
            failed += 1;
          }
        }
      });
    }

    const skipped = skipping ? dupes.length : 0;
    batch.set({ created, merged, skipped, failed, status: 'completed', finishedAt: new Date() });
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
          created,
          merged,
          skipped,
          invalid: result.invalidRows,
          failed,
        },
      },
      meta,
    );
    return toSummary(batch);
  } catch (err) {
    await LeadImportBatchModel.updateOne(
      { _id: batch._id },
      { $set: { status: 'failed', created, merged, failed, finishedAt: new Date() } },
    ).catch(() => undefined);
    throw err;
  }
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
