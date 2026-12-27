import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeadModel } from '../../../api/src/models/lead.model';
import { OutboxEventModel } from '../../../api/src/models/outbox-event.model';
import { MetaConnectionModel } from '../../../api/src/models/meta-connection.model';
import { WebhookEventModel } from '../../../api/src/models/webhook-event.model';
import { encryptSecret } from '../../../api/src/lib/secret-box';
import { parseNotification, receiveLeadgen } from '../../../api/src/services/meta/leadgen.service';
import {
  APP_ID,
  FakeGraph,
  PAGE_ID,
  PAGE_TOKEN,
  fakeLead,
  graphError,
  notification,
  setMetaEnv,
} from '../../../api/src/test/fake-graph';
import { closeTestDb, openTestDb } from '../test/db';
import { loadWorkerConfig } from '../config';
import { OutboxConsumer } from '../outbox';
import type { OutboxDoc } from '../outbox';
import { createMetaMaintenanceJob, registerMetaHandlers } from '.';

const lines: string[] = [];
const write = (obj: Record<string, unknown>, msg: string) =>
  void lines.push(`${JSON.stringify(obj)} ${msg}`);
const log = { info: write, warn: write, error: write };

let clock = new Date();
let graph: FakeGraph;
let consumer: OutboxConsumer;
const later = (ms: number) => (clock = new Date(clock.getTime() + ms));
const job = () => OutboxEventModel.findOne({ destination: 'meta_leadgen' }).lean();
const arrive = async (id: string) => {
  await receiveLeadgen(parseNotification(Buffer.from(notification(id))), 'webhook');
  clock = new Date(Date.now() + 1000);
};
const only = (id: string) => new RegExp(`^${id}$`);

beforeAll(async () => {
  const col = await openTestDb();
  // The api code in this process must use the connection the test opened.
  process.env.MONGODB_URI = 'mongodb://test/unused';
  process.env.JWT_ACCESS_SECRET = 'test-only-secret-0123456789-abcdefghijklmnop';
  (globalThis as unknown as { __mongoose: unknown }).__mongoose = Promise.resolve(mongoose);
  setMetaEnv();
  await Promise.all(
    [LeadModel, OutboxEventModel, MetaConnectionModel, WebhookEventModel].map((m) => m.init()),
  );
  consumer = new OutboxConsumer({
    collection: col as mongoose.mongo.Collection<OutboxDoc>,
    log,
    now: () => clock,
    random: () => 1,
  });
  registerMetaHandlers(consumer);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  setMetaEnv(false);
  await closeTestDb();
});
beforeEach(async () => {
  lines.length = 0;
  await Promise.all(
    [LeadModel, OutboxEventModel, MetaConnectionModel, WebhookEventModel].map((m) =>
      m.collection.deleteMany({}),
    ),
  );
  graph = new FakeGraph();
  vi.stubGlobal('fetch', graph.fetch);
  const now = new Date();
  await MetaConnectionModel.create({
    pageId: PAGE_ID,
    appId: APP_ID,
    accessTokenEnc: encryptSecret(PAGE_TOKEN, `meta:${PAGE_ID}`),
    tokenSetAt: now,
    status: 'active',
    nextReconcileAt: new Date(now.getTime() - 1000),
    nextTokenCheckAt: new Date(now.getTime() - 1000),
    connectedBy: new mongoose.Types.ObjectId(),
  });
});

describe('meta_leadgen jobs in the outbox', () => {
  it('backs off on 5xx answers and then creates the lead', async () => {
    const lead = fakeLead();
    graph.add(lead);
    graph.failNext(only(lead.id), () => graphError(1, 500), 2);
    await arrive(lead.id);
    await consumer.processNext();
    expect(await job()).toMatchObject({ status: 'pending', attempts: 1 });
    expect(await consumer.processNext()).toBe(false); // not before the backoff is over
    later(5000);
    await consumer.processNext();
    expect(await job()).toMatchObject({ status: 'pending', attempts: 2 });
    later(10_000);
    await consumer.processNext();
    expect(await job()).toMatchObject({ status: 'done', lastError: null });
    expect(await LeadModel.countDocuments({ metaLeadId: lead.id })).toBe(1);
  });

  it('waits as long as a rate limit asks, without using up attempts', async () => {
    const lead = fakeLead();
    graph.add(lead);
    const limited = () => graphError(4, 400, { 'retry-after': '1800' });
    graph.failNext(only(lead.id), limited, 12); // more often than the 8 attempts allowed
    await arrive(lead.id);
    for (let i = 0; i < 12; i++) {
      expect(await consumer.processNext()).toBe(true);
      expect(await job()).toMatchObject({ status: 'pending', attempts: 0 });
      later(1_799_000);
      expect(await consumer.processNext()).toBe(false);
      later(1000);
    }
    await consumer.processNext();
    expect((await job())?.status).toBe('done');
  });

  it('dead-letters after the last attempt, or at once when a retry cannot help', async () => {
    const lead = fakeLead();
    const noPhone = fakeLead({}, { phone_number: 'none' });
    graph.add(noPhone); // `lead` is unknown to Meta: (#100)
    await arrive(lead.id);
    for (let i = 0; i < 8; i++) {
      await consumer.processNext();
      later(3_600_000);
    }
    expect(await job()).toMatchObject({
      status: 'failed',
      attempts: 8,
      lastError: 'MetaGraphError: GRAPH_REJECTED (http 400, code 100)',
    });
    await arrive(noPhone.id);
    await consumer.drain();
    expect(await OutboxEventModel.findOne({ aggregateId: noPhone.id }).lean()).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'PermanentOutboxError: NO_VALID_PHONE',
    });
    expect(lines.join()).not.toMatch(/EAA|88017/);
  });

  it('the maintenance job checks tokens and imports what the webhook never delivered', async () => {
    const lead = fakeLead({ created_time: new Date(Date.now() - 3_600_000).toISOString() });
    graph.add(lead);
    const maintenance = createMetaMaintenanceJob(
      loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x' }),
      log,
    );
    await maintenance.tick();
    clock = new Date(Date.now() + 1000);
    await consumer.drain();
    expect(await LeadModel.countDocuments({ metaLeadId: lead.id })).toBe(1);
    expect((await MetaConnectionModel.findOne({}).lean())?.tokenCheckedAt).toBeInstanceOf(Date);
    expect(lines).toEqual([]);
  });

  it('refuses emails it does not know', async () => {
    await OutboxEventModel.create({
      type: 'lead.created',
      destination: 'email',
      aggregateType: 'lead',
      aggregateId: '1',
      maxAttempts: 3,
      nextAttemptAt: new Date(0),
      dedupeKey: 'x',
    });
    clock = new Date();
    await consumer.drain();
    expect((await OutboxEventModel.findOne({ dedupeKey: 'x' }).lean())?.status).toBe('failed');
  });
});
