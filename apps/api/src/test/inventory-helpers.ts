import type { Types } from 'mongoose';
import type { CreateProjectBody, UnitStatus } from '@re-crm/shared';
import { BlockModel } from '../models/block.model';
import { ProjectModel } from '../models/project.model';
import { UnitModel } from '../models/unit.model';
import { clearAuthData, initModels } from './auth-helpers';

/** Create indexes (unique constraints matter in these tests) for every inventory collection. */
export async function initInventoryModels(): Promise<void> {
  await initModels();
  await Promise.all([ProjectModel, BlockModel, UnitModel].map((m) => m.init()));
}

export async function clearInventoryData(): Promise<void> {
  await Promise.all([
    clearAuthData(),
    ProjectModel.collection.deleteMany({}),
    BlockModel.collection.deleteMany({}),
    UnitModel.collection.deleteMany({}),
  ]);
}

let counter = 0;
export const projectBody = (over: Partial<CreateProjectBody> = {}): CreateProjectBody => {
  counter += 1;
  return {
    name: `Project ${counter}`,
    location: { city: 'Dhaka', area: 'Gulshan' },
    type: 'RESIDENTIAL',
    status: 'ONGOING',
    ...over,
  };
};

export async function makeProject(over: Partial<CreateProjectBody> = {}) {
  const body = projectBody(over);
  return ProjectModel.create({
    name: body.name,
    location: { city: body.location.city, area: body.location.area ?? null, address: null },
    type: body.type,
    status: body.status,
  });
}

export async function makeBlock(projectId: Types.ObjectId, name = 'Block A') {
  return BlockModel.create({ projectId, name });
}

export interface MakeUnit {
  unitNo?: string;
  status?: UnitStatus;
  floor?: number;
  price?: number;
  blockId?: Types.ObjectId | null;
  unitType?: 'APARTMENT' | 'SHOP' | 'PENTHOUSE';
  holdBy?: Types.ObjectId | null;
  holdUntil?: Date | null;
  bedrooms?: number;
}

export async function makeUnit(projectId: Types.ObjectId, over: MakeUnit = {}) {
  counter += 1;
  const unitNo = over.unitNo ?? `U-${counter}`;
  return UnitModel.create({
    projectId,
    blockId: over.blockId ?? null,
    unitNo,
    unitNoKey: unitNo.toUpperCase(),
    unitType: over.unitType ?? 'APARTMENT',
    floor: over.floor ?? 1,
    sizeSqft: 1000,
    bedrooms: over.bedrooms ?? 2,
    price: over.price ?? 5_000_000,
    status: over.status ?? 'AVAILABLE',
    holdBy: over.holdBy ?? null,
    holdUntil: over.holdUntil ?? null,
  });
}

/** Run a service call and return the AppError code it throws (or "OK"). */
export async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  const { toAppError } = await import('../lib/error-mapper');
  try {
    await fn();
    return 'OK';
  } catch (err) {
    return toAppError(err).appError.code;
  }
}
