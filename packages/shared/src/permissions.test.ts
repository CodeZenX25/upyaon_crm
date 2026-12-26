import { describe, expect, it } from 'vitest';
import type { Permission, RecordScope, Role } from './index';
import {
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  permissionsFor,
  scopeFor,
} from './index';

const P = (...p: Permission[]) => p;

/**
 * Independent, literal expectation (NOT derived from ROLE_PERMISSIONS): if someone edits the
 * map, this table must be edited on purpose.
 */
const EXPECTED: Record<Role, Permission[]> = {
  ADMIN: [...PERMISSIONS],
  MARKETING: P(
    'lead:read',
    'campaign:read',
    'campaign:manage',
    'report:read',
    'inventory:read',
    'inventory:manage',
  ),
  SALES_MANAGER: P(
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
  ),
  AGENT: P(
    'lead:read',
    'lead:create',
    'lead:update',
    'booking:read',
    'booking:create',
    'inventory:read',
    'inventory:hold',
  ),
  PARTNER: P('lead:read', 'lead:create', 'inventory:read'),
  VIEWER: P('lead:read', 'booking:read', 'campaign:read', 'report:read', 'inventory:read'),
};

const cases = ROLES.flatMap((role) =>
  PERMISSIONS.map((permission) => ({
    role,
    permission,
    allowed: EXPECTED[role].includes(permission),
  })),
);

describe('RBAC matrix: every role x every permission', () => {
  it.each(cases)('$role / $permission -> $allowed', ({ role, permission, allowed }) => {
    expect(hasPermission([role], permission)).toBe(allowed);
  });

  it('covers the full matrix', () => {
    expect(cases).toHaveLength(ROLES.length * PERMISSIONS.length);
  });

  it('only ADMIN can manage users, audit logs and settings', () => {
    const adminOnly: Permission[] = [
      'user:create',
      'user:invite',
      'user:update',
      'user:deactivate',
      'user:assignRole',
      'user:assignTeam',
      'audit:read',
      'lead:delete',
      'settings:manage',
    ];
    for (const role of ROLES.filter((r) => r !== 'ADMIN'))
      for (const p of adminOnly) expect(hasPermission([role], p)).toBe(false);
  });

  it('has no unknown permission in any role and no duplicates', () => {
    for (const role of ROLES) {
      const list = ROLE_PERMISSIONS[role];
      expect(new Set(list).size).toBe(list.length);
      for (const p of list) expect(PERMISSIONS).toContain(p);
    }
  });

  it('combines permissions of several roles and denies with no roles', () => {
    expect(hasPermission(['AGENT', 'MARKETING'], 'campaign:manage')).toBe(true);
    expect(hasPermission([], 'lead:read')).toBe(false);
    expect(permissionsFor(['PARTNER'])).toEqual(['lead:read', 'lead:create', 'inventory:read']);
  });
});

describe('record scope', () => {
  const table: Array<[Role[], RecordScope]> = [
    [['ADMIN'], 'all'],
    [['MARKETING'], 'all'],
    [['SALES_MANAGER'], 'team'],
    [['AGENT'], 'own'],
    [['PARTNER'], 'own'],
    [['VIEWER'], 'team'],
    [['AGENT', 'SALES_MANAGER'], 'team'],
    [['AGENT', 'ADMIN'], 'all'],
    [[], 'own'],
  ];
  it.each(table)('%j -> %s', (roles, expected) => {
    expect(scopeFor(roles)).toBe(expected);
  });
});
