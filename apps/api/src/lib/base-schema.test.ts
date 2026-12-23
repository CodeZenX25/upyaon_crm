import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import { closeTestDb, openTestDb } from '../test/db';
import { createSoftDeleteSchema } from './base-schema';
import type { SoftDeleteModel } from './base-schema';
import { toAppError } from './error-mapper';

interface Thing {
  name: string;
  email?: string;
  secret?: string;
}
const schema = createSoftDeleteSchema<Thing>({
  name: { type: String, required: true },
  email: { type: String, unique: true, sparse: true },
});
const Thing = mongoose.model<Thing, SoftDeleteModel<Thing>>('BaseSchemaThing', schema);

beforeAll(async () => {
  await openTestDb();
  await Thing.init();
});
afterAll(closeTestDb);

describe('timestamps', () => {
  it('sets createdAt/updatedAt and bumps updatedAt on save', async () => {
    const doc = await Thing.create({ name: 'ts' });
    expect(doc.get('createdAt')).toBeInstanceOf(Date);
    const first = doc.get('updatedAt') as Date;
    await new Promise((r) => setTimeout(r, 10));
    doc.name = 'ts2';
    await doc.save();
    expect((doc.get('updatedAt') as Date).getTime()).toBeGreaterThan(first.getTime());
  });
});

describe('toJSON transform', () => {
  it('exposes id, hides _id, __v and soft-delete internals', async () => {
    const doc = await Thing.create({ name: 'json' });
    const json = doc.toJSON() as unknown as Record<string, unknown>;
    expect(json.id).toBe(String(doc._id));
    expect(json.name).toBe('json');
    expect(json).not.toHaveProperty('_id');
    expect(json).not.toHaveProperty('__v');
    expect(json).not.toHaveProperty('deletedAt');
    expect(json).not.toHaveProperty('deletedBy');
    expect(json.createdAt).toBeDefined();
    expect(JSON.parse(JSON.stringify(doc))).toMatchObject({ id: String(doc._id) });
  });
});

describe('soft delete', () => {
  it('hides deleted docs from find, findOne, count and aggregate', async () => {
    const keep = await Thing.create({ name: 'sd-keep' });
    const gone = await Thing.create({ name: 'sd-gone' });
    const by = new mongoose.Types.ObjectId();
    await gone.softDelete(by);

    expect(gone.get('deletedAt')).toBeInstanceOf(Date);
    expect(String(gone.get('deletedBy'))).toBe(String(by));

    const names = (await Thing.find({ name: /^sd-/ })).map((d) => d.name);
    expect(names).toEqual(['sd-keep']);
    expect(await Thing.findOne({ _id: gone._id })).toBeNull();
    expect(await Thing.findById(keep._id)).not.toBeNull();
    expect(await Thing.countDocuments({ name: /^sd-/ })).toBe(1);
    const agg = await Thing.aggregate([{ $match: { name: /^sd-/ } }]);
    expect(agg).toHaveLength(1);
  });

  it('withDeleted() and onlyDeleted() opt out of the filter', async () => {
    const all = await Thing.find({ name: /^sd-/ }).withDeleted();
    expect(all.map((d) => d.name).sort()).toEqual(['sd-gone', 'sd-keep']);
    const only = await Thing.find({ name: /^sd-/ }).onlyDeleted();
    expect(only.map((d) => d.name)).toEqual(['sd-gone']);
    const agg = await Thing.aggregate([{ $match: { name: /^sd-/ } }]).option({ withDeleted: true });
    expect(agg).toHaveLength(2);
  });

  it('does not update soft-deleted docs through query updates', async () => {
    const res = await Thing.updateOne({ name: 'sd-gone' }, { name: 'changed' });
    expect(res.matchedCount).toBe(0);
  });

  it('restore() brings the document back', async () => {
    const [doc] = await Thing.find({ name: 'sd-gone' }).withDeleted();
    await doc?.restore();
    expect(await Thing.findOne({ name: 'sd-gone' })).not.toBeNull();
    expect((await Thing.findOne({ name: 'sd-gone' }))?.get('deletedAt')).toBeNull();
  });
});

describe('optimistic versioning', () => {
  it('second concurrent save throws VersionError, mapped to 409 VERSION_CONFLICT', async () => {
    const created = await Thing.create({ name: 'ov' });
    const a = await Thing.findById(created._id);
    const b = await Thing.findById(created._id);
    if (!a || !b) throw new Error('missing');
    a.name = 'by-a';
    await a.save();
    b.name = 'by-b';
    const err = await b.save().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(mongoose.Error.VersionError);
    const { appError } = toAppError(err);
    expect(appError.status).toBe(409);
    expect(appError.code).toBe(ERROR_CODES.VERSION_CONFLICT);
    expect((await Thing.findById(created._id))?.name).toBe('by-a');
  });
});

describe('database errors map to API errors', () => {
  it('duplicate key -> 409 DUPLICATE_KEY without the value', async () => {
    await Thing.create({ name: 'u1', email: 'dup@example.com' });
    const err = await Thing.create({ name: 'u2', email: 'dup@example.com' }).catch(
      (e: unknown) => e,
    );
    const { appError } = toAppError(err);
    expect(appError.status).toBe(409);
    expect(appError.code).toBe(ERROR_CODES.DUPLICATE_KEY);
    expect(JSON.stringify(appError)).not.toContain('dup@example.com');
    expect(appError.details).toEqual({ fields: ['email'] });
  });

  it('schema validation -> 422', async () => {
    const err = await Thing.create({}).catch((e: unknown) => e);
    const { appError } = toAppError(err);
    expect(appError.status).toBe(422);
    expect(appError.details).toEqual([{ path: 'name', code: 'required' }]);
  });

  it('bad ObjectId -> 400', async () => {
    const err = await Thing.findById('not-an-id').catch((e: unknown) => e);
    expect(toAppError(err).appError.status).toBe(400);
  });
});
