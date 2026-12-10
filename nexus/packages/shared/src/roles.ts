/**
 * Platform RBAC — independent of Discord server ownership.
 * Discord permissions are checked separately, at the moment a guild action runs.
 */
export const ROLES = ['owner', 'admin', 'moderator', 'member', 'guest'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'platform.use',
  'party.create',
  'party.moderate',
  'admin.view',
  'users.manage',
  'users.manage_admins',
  'providers.manage',
  'announcements.send',
  'announcements.everyone',
  'infra.view',
  'security.view',
  'backups.manage',
  'guild.configure',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const MEMBER: Permission[] = ['platform.use', 'party.create'];
const MODERATOR: Permission[] = [...MEMBER, 'party.moderate', 'admin.view', 'announcements.send'];
const ADMIN: Permission[] = [
  ...MODERATOR,
  'users.manage',
  'providers.manage',
  'announcements.everyone',
  'infra.view',
  'security.view',
  'backups.manage',
  'guild.configure',
];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  guest: new Set<Permission>(['platform.use']),
  member: new Set(MEMBER),
  moderator: new Set(MODERATOR),
  admin: new Set(ADMIN),
  owner: new Set<Permission>([...ADMIN, 'users.manage_admins']),
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

const RANK: Record<Role, number> = { guest: 0, member: 1, moderator: 2, admin: 3, owner: 4 };

/** Can `actor` assign `target` role to someone currently holding `current`? */
export function canAssignRole(actor: Role, current: Role, target: Role): boolean {
  if (can(actor, 'users.manage_admins')) return true;
  if (!can(actor, 'users.manage')) return false;
  // Admins can't touch owners/admins or promote to admin/owner.
  return RANK[current] < RANK.admin && RANK[target] < RANK.admin;
}

export function roleRank(role: Role): number {
  return RANK[role];
}
