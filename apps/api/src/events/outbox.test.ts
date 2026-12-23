import mongoose, { Schema } from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OUTBOX_DEFAULT_MAX_ATTEMPTS } from '@re-crm/shared';
import { withTransaction } from '../lib/db';
import { OutboxEventModel } from '../models/outbox-event.model';
import { closeTestDb, openTestDb } from '../test/db';
import { createDomainEvent } from './domain-event';
import { EventBus, eventBus } from './event-bus';
import { publishDomainEvent } from './outbox';

// A throwaway "business" collection standing in for leads.
const Lead = mongoose.model('OutboxTestLead', new Schema({ name: String, stage: String }));

beforeAll(async () => {
  await openTestDb();
  await Lead.init();
  await OutboxEventModel.init();
});
afterAll(closeTestDb);
afterEach(() => eventBus.clear());

const leadCreated = (leadId: string) =>
  createDomainEvent({
    type: 'lead.created',
    aggregateType: 'lead',
    aggregateId: leadId,
    payload: { leadId, source: 'website' },
    correlationId: 'corr-1',
  });

describe('transactional outbox', () => {
  it('writes the outbox rows in the SAME transaction as the business data', async () => {
    const delivered = vi.fn();
    eventBus.on('lead.created', delivered);
    const id = new mongoose.Types.ObjectId();
    const event = leadCreated(String(id));
    let outsideReadInsideTx = -1;
    let insideReadInsideTx = -1;

    await withTransaction(async (tx) => {
      await Lead.create([{ _id: id, name: 'Karim', stage: 'new' }], {
        session: tx.session,
        ordered: true,
      });
      await publishDomainEvent(tx, event, { destinations: ['meta_capi', 'whatsapp'] });
      // Not committed yet: a normal reader sees neither the lead nor the outbox rows...
      outsideReadInsideTx =
        (await Lead.countDocuments({ _id: id })) +
        (await OutboxEventModel.countDocuments({ aggregateId: String(id) }));
      // ...but the transaction itself sees both.
      insideReadInsideTx =
        (await Lead.countDocuments({ _id: id }).session(tx.session)) +
        (await OutboxEventModel.countDocuments({ aggregateId: String(id) }).session(tx.session));
      expect(delivered).not.toHaveBeenCalled(); // in-process listeners wait for commit
    });

    expect(outsideReadInsideTx).toBe(0);
    expect(insideReadInsideTx).toBe(3);
    expect(await Lead.countDocuments({ _id: id })).toBe(1);

    const rows = await OutboxEventModel.find({ aggregateId: String(id) }).lean();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.destination).sort()).toEqual(['meta_capi', 'whatsapp']);
    for (const row of rows) {
      expect(row).toMatchObject({
        type: 'lead.created',
        aggregateType: 'lead',
        status: 'pending',
        attempts: 0,
        maxAttempts: OUTBOX_DEFAULT_MAX_ATTEMPTS,
        lockedUntil: null,
        lockedBy: null,
        processedAt: null,
        correlationId: 'corr-1',
        payload: { leadId: String(id), source: 'website' },
      });
      expect(row.dedupeKey).toBe(`${event.id}:${row.destination}`);
      expect(row.nextAttemptAt).toBeInstanceOf(Date);
    }
    expect(delivered).toHaveBeenCalledTimes(1); // after commit
  });

  it('rolls back business data AND outbox rows together when the transaction fails', async () => {
    const delivered = vi.fn();
    eventBus.on('*', delivered);
    const id = new mongoose.Types.ObjectId();

    await expect(
      withTransaction(async (tx) => {
        await Lead.create([{ _id: id, name: 'Ghost', stage: 'new' }], {
          session: tx.session,
          ordered: true,
        });
        await publishDomainEvent(tx, leadCreated(String(id)), { destinations: ['meta_capi'] });
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');

    expect(await Lead.countDocuments({ _id: id })).toBe(0);
    expect(await OutboxEventModel.countDocuments({ aggregateId: String(id) })).toBe(0);
    expect(delivered).not.toHaveBeenCalled();
  });

  it('is idempotent per dedupeKey (re-publishing does not duplicate rows or abort the tx)', async () => {
    const id = String(new mongoose.Types.ObjectId());
    const event = leadCreated(id);
    for (let i = 0; i < 3; i++) {
      await withTransaction(async (tx) => {
        await publishDomainEvent(tx, event, { destinations: ['email'] });
      });
    }
    expect(await OutboxEventModel.countDocuments({ aggregateId: id })).toBe(1);

    // an explicit dedupeKey de-duplicates across different event ids
    for (let i = 0; i < 2; i++) {
      await withTransaction(async (tx) => {
        await publishDomainEvent(tx, leadCreated(id), {
          destinations: ['email'],
          dedupeKey: `stage:${id}:won`,
        });
      });
    }
    expect(await OutboxEventModel.countDocuments({ aggregateId: id })).toBe(2);
  });

  it('honours maxAttempts and delayMs; no destinations means no outbox rows', async () => {
    const id = String(new mongoose.Types.ObjectId());
    const before = Date.now();
    await withTransaction(async (tx) => {
      await publishDomainEvent(tx, leadCreated(id), {
        destinations: ['meta_capi'],
        maxAttempts: 3,
        delayMs: 60_000,
      });
    });
    const row = await OutboxEventModel.findOne({ aggregateId: id }).lean();
    expect(row?.maxAttempts).toBe(3);
    expect(row?.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 59_000);

    const other = String(new mongoose.Types.ObjectId());
    const heard = vi.fn();
    eventBus.on('lead.created', heard);
    await withTransaction(async (tx) => {
      await publishDomainEvent(tx, leadCreated(other));
    });
    expect(await OutboxEventModel.countDocuments({ aggregateId: other })).toBe(0);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid outbox rows (unknown destination / type)', async () => {
    const bad = new OutboxEventModel({
      type: 'lead.created',
      destination: 'fax',
      aggregateType: 'lead',
      aggregateId: '1',
      maxAttempts: 1,
      nextAttemptAt: new Date(),
      dedupeKey: 'x',
    });
    await expect(bad.validate()).rejects.toThrow();
  });

  it('declares the documented indexes', async () => {
    const idx = await OutboxEventModel.collection.indexes();
    const has = (pred: (i: (typeof idx)[number]) => boolean) => idx.some(pred);
    expect(has((i) => i.unique === true && i.key.dedupeKey === 1)).toBe(true);
    expect(has((i) => i.key.status === 1 && i.key.nextAttemptAt === 1)).toBe(true);
    expect(has((i) => i.key.status === 1 && i.key.lockedUntil === 1)).toBe(true);
    expect(has((i) => i.key.processedAt === 1 && typeof i.expireAfterSeconds === 'number')).toBe(
      true,
    );
  });
});

describe('EventBus', () => {
  it('delivers to type and wildcard listeners in order, and supports unsubscribe', async () => {
    const bus = new EventBus();
    const calls: string[] = [];
    bus.on('lead.created', () => void calls.push('typed'));
    const off = bus.on('*', () => void calls.push('wild'));
    await bus.emit(leadCreated('1'));
    expect(calls).toEqual(['typed', 'wild']);
    off();
    await bus.emit(leadCreated('1'));
    expect(calls).toEqual(['typed', 'wild', 'typed']);
    await bus.emit(
      createDomainEvent({
        type: 'booking.created',
        aggregateType: 'booking',
        aggregateId: '2',
        payload: {},
      }),
    );
    expect(calls).toEqual(['typed', 'wild', 'typed']);
  });

  it('a failing listener never blocks the others or the emitter', async () => {
    const bus = new EventBus();
    const second = vi.fn();
    bus.on('lead.created', () => {
      throw new Error('listener bug');
    });
    bus.on('lead.created', second);
    await expect(bus.emit(leadCreated('1'))).resolves.toBeUndefined();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('createDomainEvent fills id and occurredAt but respects explicit values', () => {
    const e = leadCreated('1');
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(e.occurredAt).toBeInstanceOf(Date);
    const at = new Date('2026-01-01');
    expect(
      createDomainEvent({
        id: 'fixed',
        occurredAt: at,
        type: 'lead.created',
        aggregateType: 'l',
        aggregateId: '1',
        payload: {},
      }),
    ).toMatchObject({ id: 'fixed', occurredAt: at });
  });
});
