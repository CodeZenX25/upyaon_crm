import { Types } from 'mongoose';
import { UNIT_TYPES, emptyCounts, soldOutPercent, totalOf } from '@re-crm/shared';
import type { InventoryStats, StatusCounts, UnitStatus, UnitType } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { NotFoundError } from '../lib/errors';
import { ProjectModel } from '../models/project.model';
import { UnitModel } from '../models/unit.model';

interface Group {
  _id: { projectId: Types.ObjectId; unitType: UnitType; status: UnitStatus };
  n: number;
}

const bucket = (counts: StatusCounts) => ({
  total: totalOf(counts),
  counts,
  soldOutPercent: soldOutPercent(counts),
});

/**
 * Counts by status per project and per unit type, plus the sold-out percentage (SOLD / all units).
 * Projects without units are included with zeros. Pass `projectId` for a single project.
 */
export async function getInventoryStats(actor: Actor, projectId?: string): Promise<InventoryStats> {
  requirePermission(actor, 'inventory:read');
  const pid = projectId ? new Types.ObjectId(projectId) : undefined;

  const projects = await ProjectModel.find(pid ? { _id: pid } : {})
    .select('name')
    .sort({ name: 1 })
    .lean();
  if (pid && projects.length === 0) throw new NotFoundError('Project not found');

  const groups = await UnitModel.aggregate<Group>([
    ...(pid ? [{ $match: { projectId: pid } }] : []),
    {
      $group: {
        _id: { projectId: '$projectId', unitType: '$unitType', status: '$status' },
        n: { $sum: 1 },
      },
    },
  ]);

  const perProject = new Map<string, Map<UnitType, StatusCounts>>();
  for (const g of groups) {
    const key = String(g._id.projectId);
    const types = perProject.get(key) ?? new Map<UnitType, StatusCounts>();
    const counts = types.get(g._id.unitType) ?? emptyCounts();
    counts[g._id.status] += g.n;
    types.set(g._id.unitType, counts);
    perProject.set(key, types);
  }

  const totals = emptyCounts();
  const out: InventoryStats['projects'] = projects.map((p) => {
    const types = perProject.get(String(p._id)) ?? new Map<UnitType, StatusCounts>();
    const counts = emptyCounts();
    for (const c of types.values())
      for (const s of Object.keys(counts) as UnitStatus[]) counts[s] += c[s];
    for (const s of Object.keys(totals) as UnitStatus[]) totals[s] += counts[s];
    return {
      projectId: String(p._id),
      name: p.name,
      ...bucket(counts),
      byType: UNIT_TYPES.filter((t) => types.has(t)).map((t) => ({
        unitType: t,
        ...bucket(types.get(t) ?? emptyCounts()),
      })),
    };
  });

  return { projects: out, totals: bucket(totals) };
}
