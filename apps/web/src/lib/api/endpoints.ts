import { z } from 'zod';
import {
  ActivitySchema,
  AuthSessionSchema,
  BlockSchema,
  FormSnippetsSchema,
  ImportResultSchema,
  InventoryStatsSchema,
  LeadDetailSchema,
  LeadFormSchema,
  LeadImportSummarySchema,
  LeadSchema,
  MatchImportTemplateResultSchema,
  MetaConnectionSchema,
  MetaFailedJobSchema,
  MetaFormSchema,
  MetaHealthSchema,
  MetaRetryResultSchema,
  ProjectSchema,
  PublicUserSchema,
  UnitSchema,
  paginatedSchema,
  type AssignRolesBody,
  type ChangeUnitStatusBody,
  type ConnectMetaPageBody,
  type CreateBlockBody,
  type CreateProjectBody,
  type CreateUnitBody,
  type CreateUserBody,
  type ForgotPasswordBody,
  type HoldUnitBody,
  type InviteUserBody,
  type LeadFormBody,
  type LeadImportInput,
  type UpdateLeadFormBody,
  type LoginBody,
  type ResetPasswordBody,
  type UpdateBlockBody,
  type UpdateMetaFormBody,
  type UpdateProjectBody,
  type UpdateUnitBody,
  type UpdateUserBody,
} from '@re-crm/shared';
import type { ApiClient } from './client';

const UserListSchema = paginatedSchema(PublicUserSchema);
export type UserList = z.infer<typeof UserListSchema>;
const ProjectListSchema = paginatedSchema(ProjectSchema);
const UnitListSchema = paginatedSchema(UnitSchema);
const LeadFormListSchema = paginatedSchema(LeadFormSchema);
export type LeadFormList = z.infer<typeof LeadFormListSchema>;
const BlockListSchema = z.array(BlockSchema);
const LeadListSchema = paginatedSchema(LeadSchema);
const ActivityListSchema = paginatedSchema(ActivitySchema);
const MetaFailedJobListSchema = paginatedSchema(MetaFailedJobSchema);
const MetaFormListSchema = paginatedSchema(MetaFormSchema);
export type ProjectList = z.infer<typeof ProjectListSchema>;
export type UnitList = z.infer<typeof UnitListSchema>;

export interface UserListQuery {
  page: number;
  pageSize: number;
  /** "-createdAt" style, whitelisted by the API. */
  sort?: string;
  status?: string;
  role?: string;
}

export interface LeadFormListQuery {
  page: number;
  pageSize: number;
  sort?: string;
  status?: string;
}

export interface ProjectListQuery {
  page: number;
  pageSize: number;
  sort?: string;
  status?: string;
  type?: string;
}

export interface UnitListQuery {
  page: number;
  pageSize: number;
  sort?: string;
  status?: string;
  blockId?: string;
  unitType?: string;
}

/** Every call the web app makes, typed with the shared zod schemas (bodies in, data out). */
export function createApi(client: ApiClient) {
  return {
    login: async (body: LoginBody) => {
      const session = await client.request('/api/auth/login', {
        method: 'POST',
        body,
        auth: false,
        schema: AuthSessionSchema,
      });
      client.setSession(session);
      return session;
    },
    logout: async () => {
      try {
        await client.request('/api/auth/logout', { method: 'POST', auth: false });
      } finally {
        client.setSession(null);
      }
    },
    forgotPassword: (body: ForgotPasswordBody) =>
      client.request('/api/auth/forgot-password', { method: 'POST', body, auth: false }),
    resetPassword: (body: ResetPasswordBody) =>
      client.request('/api/auth/reset-password', { method: 'POST', body, auth: false }),

    listUsers: (q: UserListQuery, signal?: AbortSignal) => {
      const query: Record<string, string | number | undefined> = {
        page: q.page,
        pageSize: q.pageSize,
        sort: q.sort,
      };
      if (q.status) query['filter[status]'] = q.status;
      if (q.role) query['filter[roles]'] = q.role;
      return client.request('/api/users', { query, schema: UserListSchema, signal });
    },
    createUser: (body: CreateUserBody) =>
      client.request('/api/users', { method: 'POST', body, schema: PublicUserSchema }),
    inviteUser: (body: InviteUserBody) =>
      client.request('/api/users/invite', { method: 'POST', body, schema: PublicUserSchema }),
    updateUser: (id: string, body: UpdateUserBody) =>
      client.request(`/api/users/${id}`, { method: 'PATCH', body, schema: PublicUserSchema }),
    assignRoles: (id: string, body: AssignRolesBody) =>
      client.request(`/api/users/${id}/roles`, { method: 'PUT', body, schema: PublicUserSchema }),
    deactivateUser: (id: string) =>
      client.request(`/api/users/${id}/deactivate`, { method: 'POST', schema: PublicUserSchema }),
    reactivateUser: (id: string) =>
      client.request(`/api/users/${id}/reactivate`, { method: 'POST', schema: PublicUserSchema }),

    // ---- inventory ---------------------------------------------------------------------------
    listProjects: (q: ProjectListQuery, signal?: AbortSignal) => {
      const query: Record<string, string | number | undefined> = {
        page: q.page,
        pageSize: q.pageSize,
        sort: q.sort,
      };
      if (q.status) query['filter[status]'] = q.status;
      if (q.type) query['filter[type]'] = q.type;
      return client.request('/api/projects', { query, schema: ProjectListSchema, signal });
    },
    getProject: (id: string, signal?: AbortSignal) =>
      client.request(`/api/projects/${id}`, { schema: ProjectSchema, signal }),
    createProject: (body: CreateProjectBody) =>
      client.request('/api/projects', { method: 'POST', body, schema: ProjectSchema }),
    updateProject: (id: string, body: UpdateProjectBody) =>
      client.request(`/api/projects/${id}`, { method: 'PATCH', body, schema: ProjectSchema }),
    deleteProject: (id: string) => client.request(`/api/projects/${id}`, { method: 'DELETE' }),

    listBlocks: (projectId: string, signal?: AbortSignal) =>
      client.request(`/api/projects/${projectId}/blocks`, { schema: BlockListSchema, signal }),
    createBlock: (projectId: string, body: CreateBlockBody) =>
      client.request(`/api/projects/${projectId}/blocks`, {
        method: 'POST',
        body,
        schema: BlockSchema,
      }),
    updateBlock: (id: string, body: UpdateBlockBody) =>
      client.request(`/api/blocks/${id}`, { method: 'PATCH', body, schema: BlockSchema }),
    deleteBlock: (id: string) => client.request(`/api/blocks/${id}`, { method: 'DELETE' }),

    listUnits: (projectId: string, q: UnitListQuery, signal?: AbortSignal) => {
      const query: Record<string, string | number | undefined> = {
        page: q.page,
        pageSize: q.pageSize,
        sort: q.sort,
      };
      if (q.status) query['filter[status]'] = q.status;
      if (q.blockId) query['filter[blockId]'] = q.blockId;
      if (q.unitType) query['filter[unitType]'] = q.unitType;
      return client.request(`/api/projects/${projectId}/units`, {
        query,
        schema: UnitListSchema,
        signal,
      });
    },
    createUnit: (projectId: string, body: CreateUnitBody) =>
      client.request(`/api/projects/${projectId}/units`, {
        method: 'POST',
        body,
        schema: UnitSchema,
      }),
    getUnit: (id: string, signal?: AbortSignal) =>
      client.request(`/api/units/${id}`, { schema: UnitSchema, signal }),
    updateUnit: (id: string, body: UpdateUnitBody) =>
      client.request(`/api/units/${id}`, { method: 'PATCH', body, schema: UnitSchema }),
    deleteUnit: (id: string) => client.request(`/api/units/${id}`, { method: 'DELETE' }),
    holdUnit: (id: string, body: Partial<HoldUnitBody> = {}) =>
      client.request(`/api/units/${id}/hold`, { method: 'POST', body, schema: UnitSchema }),
    releaseUnit: (id: string) =>
      client.request(`/api/units/${id}/release`, { method: 'POST', schema: UnitSchema }),
    changeUnitStatus: (id: string, body: ChangeUnitStatusBody) =>
      client.request(`/api/units/${id}/status`, { method: 'POST', body, schema: UnitSchema }),
    /** `dryRun` validates only; otherwise the valid rows are imported. `csv` is the file's text. */
    importUnits: (projectId: string, csv: string, dryRun: boolean) =>
      client.request(`/api/projects/${projectId}/units/import`, {
        method: 'POST',
        rawBody: csv,
        contentType: 'text/csv',
        query: { dryRun: dryRun ? 'true' : 'false' },
        schema: ImportResultSchema,
      }),
    listLeadForms: (q: LeadFormListQuery, signal?: AbortSignal) => {
      const query: Record<string, string | number | undefined> = {
        page: q.page,
        pageSize: q.pageSize,
        sort: q.sort,
      };
      if (q.status) query['filter[status]'] = q.status;
      return client.request('/api/lead-forms', { query, schema: LeadFormListSchema, signal });
    },
    createLeadForm: (body: LeadFormBody) =>
      client.request('/api/lead-forms', { method: 'POST', body, schema: LeadFormSchema }),
    updateLeadForm: (id: string, body: UpdateLeadFormBody) =>
      client.request(`/api/lead-forms/${id}`, { method: 'PATCH', body, schema: LeadFormSchema }),
    deleteLeadForm: (id: string) => client.request(`/api/lead-forms/${id}`, { method: 'DELETE' }),
    getLeadFormSnippets: (id: string, signal?: AbortSignal) =>
      client.request(`/api/lead-forms/${id}/snippets`, { schema: FormSnippetsSchema, signal }),
    /** `dryRun` validates and counts only; otherwise the valid rows are imported. */
    importLeads: (body: LeadImportInput) =>
      client.request('/api/lead-imports', {
        method: 'POST',
        body,
        schema: LeadImportSummarySchema,
      }),
    matchImportTemplate: (headers: string[]) =>
      client.request('/api/lead-import-templates/match', {
        method: 'POST',
        body: { headers },
        schema: MatchImportTemplateResultSchema,
      }),
    listLeads: (
      q: { page: number; pageSize: number; sort?: string; search?: string },
      signal?: AbortSignal,
    ) =>
      client.request('/api/leads', {
        query: {
          page: q.page,
          pageSize: q.pageSize,
          sort: q.sort,
          search: q.search || undefined,
        },
        schema: LeadListSchema,
        signal,
      }),
    getLead: (id: string, signal?: AbortSignal) =>
      client.request(`/api/leads/${id}`, { schema: LeadDetailSchema, signal }),
    listLeadActivities: (id: string, signal?: AbortSignal) =>
      client.request(`/api/leads/${id}/activities`, {
        query: { pageSize: 100 },
        schema: ActivityListSchema,
        signal,
      }),
    metaHealth: (signal?: AbortSignal) =>
      client.request('/api/integrations/meta', { schema: MetaHealthSchema, signal }),
    connectMetaPage: (body: ConnectMetaPageBody) =>
      client.request('/api/integrations/meta/connections', {
        method: 'POST',
        body,
        schema: MetaConnectionSchema,
      }),
    disconnectMetaPage: (id: string) =>
      client.request(`/api/integrations/meta/connections/${id}`, { method: 'DELETE' }),
    reconcileMetaPage: (id: string) =>
      client.request(`/api/integrations/meta/connections/${id}/reconcile`, { method: 'POST' }),
    listMetaFailedJobs: (
      q: { page: number; pageSize: number; sort?: string },
      signal?: AbortSignal,
    ) =>
      client.request('/api/integrations/meta/failed-jobs', {
        query: { page: q.page, pageSize: q.pageSize, sort: q.sort },
        schema: MetaFailedJobListSchema,
        signal,
      }),
    /** One job, or all of them. */
    retryMetaJobs: (id?: string) =>
      client.request(`/api/integrations/meta/failed-jobs/${id ? `${id}/` : ''}retry`, {
        method: 'POST',
        schema: MetaRetryResultSchema,
      }),
    listMetaForms: (q: { page: number; pageSize: number; sort?: string }, signal?: AbortSignal) =>
      client.request('/api/integrations/meta/forms', {
        query: { page: q.page, pageSize: q.pageSize, sort: q.sort },
        schema: MetaFormListSchema,
        signal,
      }),
    updateMetaForm: (id: string, body: UpdateMetaFormBody) =>
      client.request(`/api/integrations/meta/forms/${id}`, {
        method: 'PUT',
        body,
        schema: MetaFormSchema,
      }),
    inventoryStats: (projectId?: string, signal?: AbortSignal) =>
      client.request('/api/inventory/stats', {
        query: { projectId },
        schema: InventoryStatsSchema,
        signal,
      }),
  };
}
export type Api = ReturnType<typeof createApi>;
