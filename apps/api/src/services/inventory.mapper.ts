import type { Types } from 'mongoose';
import type { Block, Project, Unit } from '@re-crm/shared';
import type { BlockDoc } from '../models/block.model';
import type { ProjectDoc } from '../models/project.model';
import type { UnitDoc } from '../models/unit.model';

type WithMeta<T> = T & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date };
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const epoch = new Date(0);

/** Explicit allow-list DTOs: internal fields (unitNoKey, createdBy, soft-delete) never leak. */
export function toProject(p: WithMeta<ProjectDoc>): Project {
  return {
    id: String(p._id),
    name: p.name,
    location: {
      city: p.location.city,
      area: p.location.area ?? null,
      address: p.location.address ?? null,
    },
    type: p.type,
    status: p.status,
    launchDate: iso(p.launchDate),
    priceRange: p.priceRange ? { min: p.priceRange.min, max: p.priceRange.max } : null,
    totalUnits: p.totalUnits ?? null,
    brochureUrl: p.brochureUrl ?? null,
    description: p.description ?? null,
    createdAt: (p.createdAt ?? epoch).toISOString(),
    updatedAt: (p.updatedAt ?? epoch).toISOString(),
  };
}

export function toBlock(b: WithMeta<BlockDoc>): Block {
  return {
    id: String(b._id),
    projectId: String(b.projectId),
    name: b.name,
    floors: b.floors ?? null,
  };
}

export function toUnit(u: WithMeta<UnitDoc>): Unit {
  return {
    id: String(u._id),
    projectId: String(u.projectId),
    blockId: u.blockId ? String(u.blockId) : null,
    unitNo: u.unitNo,
    unitType: u.unitType,
    floor: u.floor,
    sizeSqft: u.sizeSqft,
    bedrooms: u.bedrooms,
    facing: u.facing ?? null,
    price: u.price,
    status: u.status,
    holdUntil: iso(u.status === 'HELD' ? u.holdUntil : null),
    holdBy: u.status === 'HELD' && u.holdBy ? String(u.holdBy) : null,
    createdAt: (u.createdAt ?? epoch).toISOString(),
    updatedAt: (u.updatedAt ?? epoch).toISOString(),
  };
}
