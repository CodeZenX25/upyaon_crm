import {
  Building2,
  FileInput,
  LayoutDashboard,
  Upload,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@re-crm/shared';

export interface NavItem {
  id: string;
  href: string;
  /** Key in the "nav" translation namespace. */
  labelKey: 'dashboard' | 'projects' | 'leadForms' | 'importLeads' | 'users';
  icon: LucideIcon;
  /** Hidden from people whose roles lack this permission. */
  permission?: Permission;
}

/** The single list the sidebar and the mobile bottom bar render. Add new areas here. */
export const NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', href: '/', labelKey: 'dashboard', icon: LayoutDashboard },
  {
    id: 'projects',
    href: '/projects',
    labelKey: 'projects',
    icon: Building2,
    permission: 'inventory:read',
  },
  {
    id: 'lead-forms',
    href: '/lead-forms',
    labelKey: 'leadForms',
    icon: FileInput,
    permission: 'campaign:read',
  },
  {
    id: 'import-leads',
    href: '/leads/import',
    labelKey: 'importLeads',
    icon: Upload,
    permission: 'lead:import',
  },
  { id: 'users', href: '/admin/users', labelKey: 'users', icon: Users, permission: 'user:read' },
];

export function visibleNavItems(can: (p: Permission) => boolean): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.permission || can(item.permission));
}

export function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
