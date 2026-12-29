import {
  Building2,
  FileInput,
  LayoutDashboard,
  Plug,
  Split,
  Upload,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@re-crm/shared';

export interface NavItem {
  id: string;
  href: string;
  /** Key in the "nav" translation namespace. */
  labelKey:
    | 'dashboard'
    | 'leads'
    | 'projects'
    | 'leadForms'
    | 'importLeads'
    | 'metaLeads'
    | 'assignment'
    | 'users';
  icon: LucideIcon;
  /** Hidden from people whose roles lack this permission. */
  permission?: Permission;
}

/** The single list the sidebar and the mobile bottom bar render. Add new areas here. */
export const NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', href: '/', labelKey: 'dashboard', icon: LayoutDashboard },
  { id: 'leads', href: '/leads', labelKey: 'leads', icon: UserRound, permission: 'lead:read' },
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
  {
    id: 'meta-leads',
    href: '/integrations/meta',
    labelKey: 'metaLeads',
    icon: Plug,
    permission: 'campaign:read',
  },
  {
    id: 'assignment',
    href: '/assignment',
    labelKey: 'assignment',
    icon: Split,
    permission: 'lead:assign',
  },
  { id: 'users', href: '/admin/users', labelKey: 'users', icon: Users, permission: 'user:read' },
];

export function visibleNavItems(can: (p: Permission) => boolean): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.permission || can(item.permission));
}

/** Most entries the phone bottom bar can show with readable labels. */
const MOBILE_BAR_SLOTS = 5;

/** Splits the items for phones: when they do not all fit, the last slot becomes a "More" button. */
export function splitMobileNav(items: NavItem[]): { bar: NavItem[]; more: NavItem[] } {
  if (items.length <= MOBILE_BAR_SLOTS) return { bar: items, more: [] };
  return { bar: items.slice(0, MOBILE_BAR_SLOTS - 1), more: items.slice(MOBILE_BAR_SLOTS - 1) };
}

export function isActive(pathname: string, href: string): boolean {
  const under = (h: string) => pathname === h || pathname.startsWith(`${h}/`);
  if (href === '/') return pathname === '/';
  // The most specific item wins: /leads/import belongs to "Import", not also to "Leads".
  return under(href) && !NAV_ITEMS.some((i) => i.href.startsWith(`${href}/`) && under(i.href));
}
