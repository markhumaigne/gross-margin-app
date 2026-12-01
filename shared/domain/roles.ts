export type Role = 'admin' | 'accounting-head' | 'product-team';
/** Roles an Admin may hand out directly; Accounting Head is only ever transferred. */
export type AssignableRole = Exclude<Role, 'accounting-head'>;
export type Permission = 'calculator' | 'price-books' | 'users';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  'accounting-head': 'Accounting Head',
  'product-team': 'Product Team',
};

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: ['calculator', 'price-books', 'users'],
  'accounting-head': ['calculator'],
  'product-team': ['price-books'],
};

const HOME_PATHS: Record<Role, string> = {
  admin: '/calculator',
  'accounting-head': '/calculator',
  'product-team': '/price-books',
};

const PERMISSION_SEGMENTS: Record<string, Permission> = {
  calculator: 'calculator',
  // The former Sales Report page is part of the calculator now; old links redirect there.
  'sales-report': 'calculator',
  'price-books': 'price-books',
  users: 'users',
};

/**
 * Whose activity log entries each role may see: every account's (`all`), their own plus their
 * team's (`team`, see TEAM_ROLES), or only their own (`own`). The API enforces this.
 */
export type ActivityScope = 'all' | 'team' | 'own';

const ACTIVITY_SCOPES: Record<Role, ActivityScope> = {
  admin: 'all',
  'accounting-head': 'all',
  'product-team': 'own',
};

/**
 * The roles a `team` viewer manages, whose entries they see besides their own. No current role
 * has a team; the Product Head (issue #3) will see its Product Managers and Product Assistants.
 */
const TEAM_ROLES: Record<Role, readonly Role[]> = {
  admin: [],
  'accounting-head': [],
  'product-team': [],
};

export function activityScope(role: Role): ActivityScope {
  return ACTIVITY_SCOPES[role];
}

export function teamRoles(role: Role): readonly Role[] {
  return TEAM_ROLES[role];
}

export function hasPermission(role: Role | null | undefined, permission: Permission): boolean {
  return !!role && ROLE_PERMISSIONS[role].includes(permission);
}

export function homePath(role: Role): string {
  return HOME_PATHS[role];
}

/** The permission guarding a URL's first path segment, or null for unguarded paths. */
export function pathPermission(url: string): Permission | null {
  const path = url.split(/[?#]/)[0];
  const segment = path.split('/').filter(Boolean)[0] ?? '';
  return PERMISSION_SEGMENTS[segment] ?? null;
}
