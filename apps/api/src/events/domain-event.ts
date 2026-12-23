import { randomUUID } from 'node:crypto';
import type { DomainEventType } from '@re-crm/shared';

export interface DomainEvent<P extends Record<string, unknown> = Record<string, unknown>> {
  /** Unique id, also used to de-duplicate outbox rows. */
  id: string;
  type: DomainEventType;
  occurredAt: Date;
  aggregateType: string; // e.g. "lead"
  aggregateId: string;
  /** Keep minimal (ids, stage names). Do not put raw phone numbers or emails here. */
  payload: P;
  actorId?: string;
  correlationId?: string;
}

export function createDomainEvent<P extends Record<string, unknown>>(
  input: Omit<DomainEvent<P>, 'id' | 'occurredAt'> & { id?: string; occurredAt?: Date },
): DomainEvent<P> {
  return { ...input, id: input.id ?? randomUUID(), occurredAt: input.occurredAt ?? new Date() };
}
