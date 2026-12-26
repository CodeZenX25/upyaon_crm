import type { OutboxDestination } from '@re-crm/shared';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import type { ClientSession, Types } from 'mongoose';

/**
 * Where a lead event must be delivered outside the system. Meta's Conversions API only gets events
 * for leads that consented to marketing AND came from a Meta click (a click id or a Meta lead form).
 * The worker's delivery handler checks consent again before it sends anything.
 */
export function leadDestinations(args: {
  consentMarketing: boolean;
  isMetaLead: boolean;
}): OutboxDestination[] {
  return args.consentMarketing && args.isMetaLead ? ['meta_capi'] : [];
}

export async function isMetaLead(
  lead: { _id: Types.ObjectId; source: string },
  session?: ClientSession,
): Promise<boolean> {
  if (lead.source === 'meta_lead_ad') return true;
  const attribution = await LeadAttributionModel.findOne({ leadId: lead._id })
    .select('lastTouch firstTouch')
    .session(session ?? null)
    .lean();
  const t = attribution?.lastTouch ?? attribution?.firstTouch;
  return Boolean(t?.fbclid || t?.fbc || t?.fbp);
}
