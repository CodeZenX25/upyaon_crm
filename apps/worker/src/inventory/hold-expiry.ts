import type mongoose from 'mongoose';
import { AUDIT_LOGS_COLLECTION_NAME, UNITS_COLLECTION_NAME } from '@re-crm/shared';
import { IntervalJob } from '../interval-job';

type Db = mongoose.mongo.Db;
type MongoClient = mongoose.mongo.MongoClient;

export interface HoldExpiryLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

/**
 * Release every unit whose hold has expired: HELD -> AVAILABLE, hold fields cleared, one
 * `unit.hold_expired` audit row per unit.
 *
 * Safe to run from several workers at once and while the API takes holds:
 *  - each unit is claimed with ONE conditional update (`status: HELD, holdUntil <= now`), so two
 *    workers never release (or audit) the same unit twice;
 *  - a unit the API re-held a moment earlier no longer matches (its holdUntil is in the future);
 *  - the release and its audit row are one transaction.
 * Returns how many holds were released (at most `batchSize`).
 */
export async function releaseExpiredHolds(
  client: MongoClient,
  db: Db,
  now: Date,
  batchSize: number,
): Promise<number> {
  const units = db.collection(UNITS_COLLECTION_NAME);
  const audit = db.collection(AUDIT_LOGS_COLLECTION_NAME);
  let released = 0;

  while (released < batchSize) {
    const session = client.startSession();
    let found = false;
    try {
      await session.withTransaction(async () => {
        found = false; // the callback may be retried by the driver
        const unit = await units.findOneAndUpdate(
          { status: 'HELD', holdUntil: { $lte: now }, deletedAt: null },
          { $set: { status: 'AVAILABLE', holdBy: null, holdUntil: null, updatedAt: now } },
          { session, returnDocument: 'before' },
        );
        if (!unit) return;
        found = true;
        await audit.insertOne(
          {
            action: 'unit.hold_expired',
            success: true,
            actorId: null,
            targetType: 'unit',
            targetId: String(unit._id),
            ip: null,
            userAgent: null,
            requestId: null,
            metadata: {
              projectId: String(unit.projectId),
              heldBy: unit.holdBy ? String(unit.holdBy) : null,
            },
            createdAt: now,
            __v: 0,
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    if (!found) break;
    released++;
  }
  return released;
}

export interface HoldExpiryJobOptions {
  /** Releases the expired holds as of `now` and returns how many. */
  release: (now: Date) => Promise<number>;
  intervalMs: number;
  log: HoldExpiryLogger;
  now?: () => Date;
}

/** Releases expired holds on a schedule (see IntervalJob). */
export class HoldExpiryJob extends IntervalJob {
  constructor(opts: HoldExpiryJobOptions) {
    super({
      intervalMs: opts.intervalMs,
      now: opts.now,
      run: async (now) => {
        const released = await opts.release(now);
        if (released > 0) opts.log.info({ released }, 'released expired unit holds');
      },
      onError: (err) =>
        opts.log.error(
          { errorName: err instanceof Error ? err.name : 'unknown' },
          'releasing expired unit holds failed',
        ),
    });
  }
}
