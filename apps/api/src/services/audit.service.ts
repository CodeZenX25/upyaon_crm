import { Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import type { AuditAction } from '@re-crm/shared';
import { AuditLogModel } from '../models/audit-log.model';

/** Who/where a request came from. Passed from the route handler into services. */
export interface RequestMeta {
  ip: string;
  userAgent?: string;
  requestId?: string;
}

export interface AuditEntry {
  action: AuditAction;
  success?: boolean;
  actorId?: string | null;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}

const FORBIDDEN_METADATA_KEY = /pass|token|secret|hash|email|phone|cookie|authorization|mobile/i;

/** Drop anything that could be a secret or personal data. Scalars and short arrays only. */
export function sanitizeMetadata(
  input: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (FORBIDDEN_METADATA_KEY.test(key)) continue;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      out[key] = typeof value === 'string' ? value.slice(0, 200) : value;
    } else if (Array.isArray(value)) {
      out[key] = value.filter((v) => typeof v === 'string').slice(0, 20);
    }
  }
  return out;
}

/** Append an AuditLog row. Pass `session` to make it part of the caller's transaction. */
export async function recordAudit(
  entry: AuditEntry,
  meta: RequestMeta,
  session?: ClientSession,
): Promise<void> {
  await recordAudits([entry], meta, session);
}

/** Many rows at once, for an action that touches many records. */
export async function recordAudits(
  entries: AuditEntry[],
  meta: RequestMeta,
  session?: ClientSession,
): Promise<void> {
  if (entries.length === 0) return;
  await AuditLogModel.insertMany(
    entries.map((entry) => ({
      action: entry.action,
      success: entry.success ?? true,
      actorId:
        entry.actorId && Types.ObjectId.isValid(entry.actorId)
          ? new Types.ObjectId(entry.actorId)
          : null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      ip: meta.ip,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      requestId: meta.requestId ?? null,
      metadata: sanitizeMetadata(entry.metadata),
    })),
    { session, ordered: true },
  );
}
