import { Types } from 'mongoose';
import { ERROR_CODES, normalizeUnitNo, validateUnitCsv } from '@re-crm/shared';
import type { ImportResult } from '@re-crm/shared';
import { getConfig } from '../config';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ValidationError } from '../lib/errors';
import { BlockModel } from '../models/block.model';
import { UnitModel } from '../models/unit.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { assertProjectExists } from './project.service';

/**
 * Import units from CSV text.
 *  - `dryRun`: validate only and report (the wizard's preview step).
 *  - otherwise: every VALID row is inserted in one transaction; invalid rows are skipped and
 *    reported. A file-level problem (empty, missing columns, too many rows) rejects the whole file.
 * The caller must already have enforced the byte limit (see readLimitedText).
 */
export async function importUnits(
  actor: Actor,
  projectId: string,
  csvText: string,
  options: { dryRun: boolean },
  meta: RequestMeta,
): Promise<ImportResult> {
  requirePermission(actor, 'inventory:manage');
  await assertProjectExists(projectId);
  const pid = new Types.ObjectId(projectId);

  const [blocks, existing] = await Promise.all([
    BlockModel.find({ projectId: pid }).select('name').lean(),
    UnitModel.find({ projectId: pid }).select('unitNoKey').lean(),
  ]);
  const blockIds = new Map(blocks.map((b) => [b.name.toLowerCase(), b._id]));

  const result = validateUnitCsv(csvText, {
    blockNames: new Set(blockIds.keys()),
    existingUnitNos: new Set(existing.map((u) => u.unitNoKey)),
    maxRows: getConfig().IMPORT_MAX_ROWS,
  });
  if (result.fatal)
    throw new ValidationError('The import file cannot be used', {
      code: ERROR_CODES.IMPORT_FILE_INVALID,
      details: result.fatal,
    });

  let created = 0;
  if (!options.dryRun && result.rows.length > 0) {
    created = await withTransaction(async (tx) => {
      const docs = result.rows.map((r) => ({
        projectId: pid,
        blockId: r.blockName ? (blockIds.get(r.blockName.toLowerCase()) ?? null) : null,
        unitNo: r.unitNo,
        unitNoKey: normalizeUnitNo(r.unitNo),
        unitType: r.unitType,
        floor: r.floor,
        sizeSqft: r.sizeSqft,
        bedrooms: r.bedrooms,
        facing: r.facing,
        price: r.price,
        status: 'AVAILABLE' as const,
      }));
      // A concurrent import of the same unit number trips the unique index: the whole batch
      // rolls back and the caller gets 409 DUPLICATE_KEY, never a half-written import.
      const inserted = await UnitModel.insertMany(docs, { session: tx.session, ordered: true });
      await recordAudit(
        {
          action: 'unit.imported',
          actorId: actor.id,
          targetType: 'project',
          targetId: projectId,
          metadata: {
            created: inserted.length,
            invalid: result.invalidRows,
            total: result.totalRows,
          },
        },
        meta,
        tx.session,
      );
      return inserted.length;
    });
  }

  return {
    dryRun: options.dryRun,
    totalRows: result.totalRows,
    validRows: result.rows.length,
    invalidRows: result.invalidRows,
    created,
    errors: result.errors,
    errorsTruncated: result.errorsTruncated,
    ignoredColumns: result.ignoredColumns,
  };
}
