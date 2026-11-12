import type { IconName } from './icons';

export type AdminNavGroup = 'main' | 'online' | 'ops' | 'foot';

export interface AdminNavItem {
  key: string;
  label: string;
  href: string;
  icon: IconName;
  group: AdminNavGroup;
  count?: number;
  external?: boolean;
  current?: boolean;
}

export const NAV_GROUP_LABEL: Record<Exclude<AdminNavGroup, 'main' | 'foot'>, string> = {
  online: 'Online store',
  ops: 'Operations',
};
