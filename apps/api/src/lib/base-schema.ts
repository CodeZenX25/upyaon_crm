import mongoose from 'mongoose';
import { Schema } from 'mongoose';
import type { Query, SchemaDefinition, SchemaOptions } from 'mongoose';

/**
 * Options every collection uses:
 *  - timestamps (createdAt / updatedAt)
 *  - optimistic concurrency: `doc.save()` throws VersionError (mapped to 409) if the
 *    document changed since it was loaded
 *  - toJSON: exposes `id`, hides `_id`, `__v`, `deletedAt`, `deletedBy`
 */
export const baseSchemaOptions: SchemaOptions = {
  timestamps: true,
  optimisticConcurrency: true,
  versionKey: '__v',
  toJSON: {
    virtuals: true,
    versionKey: false,
    transform(_doc, ret: Record<string, unknown>) {
      ret.id = String(ret._id);
      delete ret._id;
      delete ret.__v;
      delete ret.deletedAt;
      delete ret.deletedBy;
      return ret;
    },
  },
  toObject: { virtuals: true, versionKey: false },
};

/** Query helpers added by softDeletePlugin. */
export interface SoftDeleteQueryHelpers {
  withDeleted<Q>(this: Q): Q;
  onlyDeleted<Q>(this: Q): Q;
}

/** Instance methods added by softDeletePlugin. */
export interface SoftDeleteMethods {
  softDelete(by?: mongoose.Types.ObjectId): Promise<unknown>;
  restore(): Promise<unknown>;
}

/** Model type for schemas that use softDeletePlugin: `mongoose.model<T, SoftDeleteModel<T>>(...)`. */
export type SoftDeleteModel<T> = mongoose.Model<T, SoftDeleteQueryHelpers, SoftDeleteMethods>;

export interface SoftDeleteFields {
  deletedAt: Date | null;
  deletedBy: mongoose.Types.ObjectId | null;
}

const QUERY_HOOKS = [
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'updateOne',
  'updateMany',
  'countDocuments',
  'replaceOne',
] as const;

/**
 * Soft delete for collections where users can delete records.
 *  - `doc.softDelete(userId?)` / `doc.restore()`
 *  - every read/update query automatically excludes deleted records
 *  - opt out with `.withDeleted()`; list only deleted with `.onlyDeleted()`
 * Aggregations get a leading `$match` unless `aggregate().option({ withDeleted: true })`.
 * Index tip: include `deletedAt` as the last key of compound indexes that serve list screens.
 */
export function softDeletePlugin(schema: Schema): void {
  schema.add({
    deletedAt: { type: Date, default: null, index: true },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  });

  for (const hook of QUERY_HOOKS) {
    schema.pre(hook, function (this: Query<unknown, unknown>) {
      if (this.getOptions().withDeleted) return;
      const filter = this.getFilter();
      if ('deletedAt' in filter) return; // caller chose explicitly (e.g. onlyDeleted)
      this.where({ deletedAt: null });
    });
  }

  schema.pre('aggregate', function () {
    const opts = this.options as { withDeleted?: boolean };
    if (opts.withDeleted) return;
    this.pipeline().unshift({ $match: { deletedAt: null } });
  });

  const helpers = schema.query as Record<string, unknown>;
  helpers.withDeleted = function (this: Query<unknown, unknown>) {
    return this.setOptions({ withDeleted: true });
  };
  helpers.onlyDeleted = function (this: Query<unknown, unknown>) {
    return this.setOptions({ withDeleted: true }).where({ deletedAt: { $ne: null } });
  };

  schema.methods.softDelete = async function (by?: mongoose.Types.ObjectId) {
    this.set({ deletedAt: new Date(), deletedBy: by ?? null });
    return this.save();
  };
  schema.methods.restore = async function () {
    this.set({ deletedAt: null, deletedBy: null });
    return this.save();
  };
}

/** Schema with timestamps, optimistic versioning and the clean toJSON transform. */
export function createBaseSchema<T>(
  definition: SchemaDefinition,
  options: SchemaOptions = {},
): Schema<T> {
  return new Schema(definition, {
    ...baseSchemaOptions,
    ...options,
  } as never) as unknown as Schema<T>;
}

/**
 * Same as createBaseSchema plus soft delete. Use for collections where users can delete records:
 *   const schema = createSoftDeleteSchema<Lead>({ name: String });
 *   const LeadModel = mongoose.model<Lead, SoftDeleteModel<Lead>>('Lead', schema);
 */
export function createSoftDeleteSchema<T>(
  definition: SchemaDefinition,
  options: SchemaOptions = {},
): Schema<T, SoftDeleteModel<T>, SoftDeleteMethods, SoftDeleteQueryHelpers> {
  const schema = new Schema(definition, { ...baseSchemaOptions, ...options } as never);
  schema.plugin(softDeletePlugin);
  return schema as unknown as Schema<
    T,
    SoftDeleteModel<T>,
    SoftDeleteMethods,
    SoftDeleteQueryHelpers
  >;
}
