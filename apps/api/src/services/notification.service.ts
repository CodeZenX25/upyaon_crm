/** In-app notifications. Written with the change they are about; read only by their owner. */
import { Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import type { MarkReadBody, Notification, NotificationList } from '@re-crm/shared';
import type { Actor } from '../lib/auth/rbac';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { LeadModel } from '../models/lead.model';
import { NotificationModel } from '../models/notification.model';
import type { NotificationDoc } from '../models/notification.model';
import { UserModel } from '../models/user.model';
import { leadScopeFilter } from './lead-access';

const LIST: ListQueryConfig = {
  sortable: ['createdAt'],
  filterable: {},
  defaultSort: '-createdAt',
};
type Row = NotificationDoc & { _id: Types.ObjectId; createdAt?: Date };

export type NewNotification = Pick<NotificationDoc, 'userId' | 'type'> & Partial<NotificationDoc>;

/** Call inside the transaction of the change, so neither can exist without the other. */
export async function notify(items: NewNotification[], session: ClientSession): Promise<void> {
  if (items.length > 0) await NotificationModel.insertMany(items, { session, ordered: true });
}

export async function listNotifications(
  actor: Actor,
  params: URLSearchParams,
): Promise<NotificationList> {
  const mine = { userId: new Types.ObjectId(actor.id) };
  const [page, unread] = await Promise.all([
    paginate<NotificationDoc>(NotificationModel, buildListQuery(params, LIST), mine),
    NotificationModel.countDocuments({ ...mine, readAt: null }),
  ]);
  const rows = page.items as Row[];
  const [leads, agents] = await Promise.all([
    LeadModel.find({
      $and: [{ _id: { $in: rows.flatMap((r) => r.leadId ?? []) } }, leadScopeFilter(actor)],
    })
      .select('name')
      .lean(),
    UserModel.find({ _id: { $in: rows.flatMap((r) => r.agentId ?? []) } })
      .select('name')
      .lean(),
  ]);
  const names = new Map([...leads, ...agents].map((d) => [String(d._id), d.name]));
  const nameOf = (id: Types.ObjectId | null) => (id && names.get(String(id))) || null;
  const items = rows.map((r): Notification => ({
    id: String(r._id),
    type: r.type,
    leadId: r.leadId ? String(r.leadId) : null,
    leadName: nameOf(r.leadId),
    count: r.count,
    sourceName: r.sourceName,
    agentName: nameOf(r.agentId),
    fallback: r.fallback,
    read: r.readAt !== null,
    createdAt: (r.createdAt ?? new Date(0)).toISOString(),
  }));
  return { ...page, items, unread };
}

export async function markNotificationsRead(actor: Actor, body: MarkReadBody) {
  const { modifiedCount } = await NotificationModel.updateMany(
    {
      userId: new Types.ObjectId(actor.id),
      readAt: null,
      ...(body.ids ? { _id: { $in: body.ids } } : {}),
    },
    { $set: { readAt: new Date() } },
  );
  return { read: modifiedCount };
}
