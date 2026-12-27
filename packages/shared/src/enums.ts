import { z } from 'zod';

export const ROLES = ['ADMIN', 'MARKETING', 'SALES_MANAGER', 'AGENT', 'PARTNER', 'VIEWER'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

/** Pipeline stage keys. Labels, required fields, SLAs and allowed moves live in PipelineConfig. */
export const LEAD_STAGES = [
  'new',
  'contacted',
  'qualified',
  'site_visit_scheduled',
  'site_visit_done',
  'negotiation',
  'booking',
  'sold',
  'lost',
  'nurture',
] as const;
export const LeadStageSchema = z.enum(LEAD_STAGES);
export type LeadStage = z.infer<typeof LeadStageSchema>;

export const LEAD_SOURCES = [
  'meta_lead_ad',
  'website',
  'whatsapp',
  'manual',
  'partner',
  'walk_in',
  'referral',
  'call',
  'import',
  /** A Meta Leads Center export uploaded as a file (the webhook source is meta_lead_ad). */
  'meta_lead_import',
] as const;
export const LeadSourceSchema = z.enum(LEAD_SOURCES);
export type LeadSource = z.infer<typeof LeadSourceSchema>;
