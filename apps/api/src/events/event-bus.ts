import type { DomainEventType } from '@re-crm/shared';
import { logger } from '../lib/logger';
import type { DomainEvent } from './domain-event';

export type EventHandler = (event: DomainEvent) => void | Promise<void>;

/**
 * In-process event layer for internal side effects (cache refresh, notifications to the UI...).
 * Handlers run sequentially; one failing handler never blocks the others or the caller.
 * Anything that must reach an EXTERNAL system goes through the outbox instead.
 */
export class EventBus {
  private readonly handlers = new Map<DomainEventType | '*', EventHandler[]>();

  on(type: DomainEventType | '*', handler: EventHandler): () => void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
    return () => {
      this.handlers.set(
        type,
        (this.handlers.get(type) ?? []).filter((h) => h !== handler),
      );
    };
  }

  async emit(event: DomainEvent): Promise<void> {
    const list = [...(this.handlers.get(event.type) ?? []), ...(this.handlers.get('*') ?? [])];
    for (const handler of list) {
      try {
        await handler(event);
      } catch (err) {
        logger.error(
          {
            eventType: event.type,
            eventId: event.id,
            errorName: err instanceof Error ? err.name : 'unknown',
          },
          'event handler failed',
        );
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}

export const eventBus = new EventBus();
