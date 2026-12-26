import type { z } from 'zod';
import {
  AuthSessionSchema,
  PublicUserSchema,
  paginatedSchema,
  type AssignRolesBody,
  type CreateUserBody,
  type ForgotPasswordBody,
  type InviteUserBody,
  type LoginBody,
  type ResetPasswordBody,
  type UpdateUserBody,
} from '@re-crm/shared';
import type { ApiClient } from './client';

const UserListSchema = paginatedSchema(PublicUserSchema);
export type UserList = z.infer<typeof UserListSchema>;

export interface UserListQuery {
  page: number;
  pageSize: number;
  /** "-createdAt" style, whitelisted by the API. */
  sort?: string;
  status?: string;
  role?: string;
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
  };
}
export type Api = ReturnType<typeof createApi>;
