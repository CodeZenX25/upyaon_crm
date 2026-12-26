import type { Role } from './enums';

/** Every action the API can authorize, as `resource:action`. Add new ones here first. */
export const PERMISSIONS = [
  'user:read',
  'user:create',
  'user:invite',
  'user:update',
  'user:deactivate',
  'user:assignRole',
  'user:assignTeam',
  'audit:read',
  'lead:read',
  'lead:create',
  'lead:update',
  'lead:delete',
  'lead:assign',
  'lead:import',
  'booking:read',
  'booking:create',
  'campaign:read',
  'campaign:manage',
  'report:read',
  'settings:manage',
  'inventory:read',
  'inventory:manage',
  'inventory:hold',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Role -> permissions. Single source of truth for backend guards and frontend UI gating. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  ADMIN: PERMISSIONS,
  MARKETING: [
    'lead:read',
    'campaign:read',
    'campaign:manage',
    'report:read',
    'inventory:read',
    'inventory:manage',
  ],
  SALES_MANAGER: [
    'user:read',
    'lead:read',
    'lead:create',
    'lead:update',
    'lead:assign',
    'lead:import',
    'booking:read',
    'booking:create',
    'campaign:read',
    'report:read',
    'inventory:read',
    'inventory:hold',
  ],
  AGENT: [
    'lead:read',
    'lead:create',
    'lead:update',
    'booking:read',
    'booking:create',
    'inventory:read',
    'inventory:hold',
  ],
  PARTNER: ['lead:read', 'lead:create', 'inventory:read'],
  VIEWER: ['lead:read', 'booking:read', 'campaign:read', 'report:read', 'inventory:read'],
};

/** How much of a resource a role may see: every record, the team's records, or only its own. */
export const RECORD_SCOPES = ['all', 'team', 'own'] as const;
export type RecordScope = (typeof RECORD_SCOPES)[number];

export const ROLE_SCOPE: Readonly<Record<Role, RecordScope>> = {
  ADMIN: 'all',
  MARKETING: 'all',
  SALES_MANAGER: 'team',
  AGENT: 'own',
  PARTNER: 'own',
  VIEWER: 'team',
};

const SCOPE_RANK: Record<RecordScope, number> = { own: 0, team: 1, all: 2 };

export function hasPermission(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((r) => ROLE_PERMISSIONS[r].includes(permission));
}

export function permissionsFor(roles: readonly Role[]): Permission[] {
  return PERMISSIONS.filter((p) => hasPermission(roles, p));
}

/** Widest scope among the roles (a user with AGENT + SALES_MANAGER sees the team). No roles = own. */
export function scopeFor(roles: readonly Role[]): RecordScope {
  return roles.reduce<RecordScope>(
    (best, r) => (SCOPE_RANK[ROLE_SCOPE[r]] > SCOPE_RANK[best] ? ROLE_SCOPE[r] : best),
    'own',
  );
}
