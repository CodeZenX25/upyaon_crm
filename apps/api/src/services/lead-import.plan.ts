/**
 * Decide what every parsed row will do, without writing anything. The dry run reports this plan and
 * the real import executes it, so the two cannot disagree.
 */
import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import type { LeadImportBody, LeadImportErrorCode, ParsedLeadRow } from '@re-crm/shared';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import type { TouchDoc } from '../models/lead-attribution.model';
import { LeadModel } from '../models/lead.model';

const LOOKUP_CHUNK = 1000;

export const importKeyOf = (r: ParsedLeadRow): string =>
  r.metaLeadId
    ? `meta:${r.metaLeadId}`
    : `row:${createHash('sha256').update(r.fingerprint).digest('hex')}`;

/** Ad data a row brings or a touch holds. A website form's own `formId` does not count. */
export const hasAdData = (t: Partial<TouchDoc>): boolean =>
  Boolean(
    t.campaignId ||
    t.adsetId ||
    t.adId ||
    t.campaignName ||
    t.adName ||
    (t.formId && t.source !== 'website'),
  );

export type PlannedRow = { row: ParsedLeadRow; key: string } & (
  | { kind: 'create' }
  | { kind: 'merge' | 'enrich'; leadId?: Types.ObjectId; fileRow?: number }
  | { kind: 'skip'; code: LeadImportErrorCode }
);

const chunks = <T>(items: T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / LOOKUP_CHUNK) }, (_, i) =>
    items.slice(i * LOOKUP_CHUNK, (i + 1) * LOOKUP_CHUNK),
  );

export async function planImport(
  rows: ParsedLeadRow[],
  duplicates: LeadImportBody['duplicates'],
): Promise<PlannedRow[]> {
  const keyed = rows.map((row) => ({ row, key: importKeyOf(row) }));

  const byPhone = new Map<string, Types.ObjectId>();
  for (const slice of chunks([...new Set(rows.flatMap((r) => r.phones.map((p) => p.e164)))])) {
    const leads = await LeadModel.find({ phoneKeys: { $in: slice }, mergedInto: null })
      .select('_id phoneKeys')
      .lean();
    for (const l of leads)
      for (const k of l.phoneKeys) if (!byPhone.has(k)) byPhone.set(k, l._id as Types.ObjectId);
  }

  // Rows imported before, including onto leads that were merged away or deleted since.
  const byKey = new Map<string, { id: Types.ObjectId; gone: boolean }>();
  for (const slice of chunks(keyed)) {
    const metaIds = slice.flatMap((k) => (k.row.metaLeadId ? [k.row.metaLeadId] : []));
    const leads = await LeadModel.find({
      $or: [
        { importKeys: { $in: slice.map((k) => k.key) } },
        ...(metaIds.length > 0 ? [{ metaLeadId: { $in: metaIds } }] : []),
      ],
    })
      .withDeleted()
      .select('_id importKeys metaLeadId mergedInto deletedAt')
      .lean();
    for (const l of leads) {
      const id = (l.mergedInto ?? l._id) as Types.ObjectId;
      const gone = l.deletedAt !== null;
      for (const key of [...l.importKeys, ...(l.metaLeadId ? [`meta:${l.metaLeadId}`] : [])])
        if (!byKey.has(key) || l.mergedInto === null) byKey.set(key, { id, gone });
    }
  }

  const known = [...byKey.values()].map((v) => v.id).concat([...byPhone.values()]);
  const attributed = new Set<string>();
  for (const slice of chunks(known)) {
    const docs = await LeadAttributionModel.find({ leadId: { $in: slice } })
      .select('leadId touchpoints')
      .lean();
    for (const d of docs) if (d.touchpoints.some(hasAdData)) attributed.add(String(d.leadId));
  }

  const seenKeys = new Set<string>();
  const fileRowByPhone = new Map<string, number>();
  return keyed.map(({ row, key }): PlannedRow => {
    const skip = (code: LeadImportErrorCode): PlannedRow => ({ row, key, kind: 'skip', code });
    const enrich = (leadId: Types.ObjectId): PlannedRow => {
      attributed.add(String(leadId));
      return { row, key, kind: 'enrich', leadId };
    };
    const bringsAdData = hasAdData(row.touch);
    if (row.isTest) return skip('TEST_LEAD');
    if (seenKeys.has(key)) return skip('REPEATED_ROW');
    seenKeys.add(key);

    const before = byKey.get(key);
    if (before)
      return !before.gone && bringsAdData && !attributed.has(String(before.id))
        ? enrich(before.id)
        : skip('ALREADY_IMPORTED');

    const leadId = row.phones.map((p) => byPhone.get(p.e164)).find(Boolean);
    const fileRow = row.phones.map((p) => fileRowByPhone.get(p.e164)).find(Boolean);
    if (leadId) {
      if (bringsAdData && !attributed.has(String(leadId))) return enrich(leadId);
      return duplicates === 'skip'
        ? skip('DUPLICATE_SKIPPED')
        : { row, key, kind: 'merge', leadId };
    }
    if (fileRow !== undefined)
      return duplicates === 'skip'
        ? skip('DUPLICATE_SKIPPED')
        : { row, key, kind: 'merge', fileRow };
    for (const p of row.phones) fileRowByPhone.set(p.e164, row.row);
    return { row, key, kind: 'create' };
  });
}
