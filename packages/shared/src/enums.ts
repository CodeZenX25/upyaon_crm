import { z } from 'zod';

export const ROLES = ['ADMIN', 'MARKETING', 'SALES_MANAGER', 'AGENT', 'PARTNER', 'VIEWER'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const LEAD_STAGES = [
  'new',
  'contacted',
  'qualified',
  'site_visit_scheduled',
  'site_visit_done',
  'negotiation',
  'booked',
  'lost',
] as const;
export const LeadStageSchema = z.enum(LEAD_STAGES);
export type LeadStage = z.infer<typeof LeadStageSchema>;

export const LEAD_SOURCES = ['meta_lead_ad', 'website', 'whatsapp', 'manual', 'partner'] as const;
export const LeadSourceSchema = z.enum(LEAD_SOURCES);
export type LeadSource = z.infer<typeof LeadSourceSchema>;
