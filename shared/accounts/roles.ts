export type Role =
  'admin' | 'accounting-head' | 'product-head' | 'product-manager' | 'product-assistant';
/**
 * Roles that can be handed out directly. Accounting Head and Product Head (one holder each) are
 * only ever transferred.
 */
export type AssignableRole = Exclude<Role, 'accounting-head' | 'product-head'>;
export type Permission =
  | 'calculator'
  | 'price-books'
  | 'price-book-import'
  | 'price-book-lock'
  | 'price-book-archive'
  | 'users';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  'accounting-head': 'Accounting Head',
  'product-head': 'Product Head',
  'product-manager': 'Product Manager',
  'product-assistant': 'Product Assistant',
};

/**
 * `users` opens Accounts and User accounts; which accounts and actions each role gets there comes from
 * `manageableRoles` in user-accounts.ts. `price-book-lock` locks and unlocks price books.
 * `price-book-archive` archives, restores and deletes them, and opens the Archive page.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: [
    'calculator',
    'price-books',
    'price-book-import',
    'price-book-lock',
    'price-book-archive',
    'users',
  ],
  'accounting-head': ['calculator'],
  'product-head': [
    'price-books',
    'price-book-import',
    'price-book-lock',
    'price-book-archive',
    'users',
  ],
  'product-manager': ['price-books'],
  'product-assistant': ['price-books'],
};

/**
 * Product Managers and Product Assistants: they work only on the price books the Product Head
 * gave them, and the Product Head manages their accounts.
 */
export const PRODUCT_STAFF_ROLES = ['product-manager', 'product-assistant'] as const;
export type ProductStaffRole = (typeof PRODUCT_STAFF_ROLES)[number];

export function isProductStaff(role: Role | null | undefined): role is ProductStaffRole {
  return role === 'product-manager' || role === 'product-assistant';
}

const HOME_PATHS: Record<Role, string> = {
  admin: '/calculator',
  'accounting-head': '/calculator',
  'product-head': '/price-books',
  'product-manager': '/price-books',
  'product-assistant': '/price-books',
};

const PERMISSION_SEGMENTS: Record<string, Permission> = {
  calculator: 'calculator',
  // The former Sales Report page is part of the calculator now; old links redirect there.
  'sales-report': 'calculator',
  'price-books': 'price-books',
  archive: 'price-book-archive',
  accounts: 'users',
  users: 'users',
};

/**
 * Whose activity log entries each role may see: every account's (`all`), their own plus their
 * team's (`team`, see TEAM_ROLES), or only their own (`own`). The API enforces this. The
 * Accounting Head sees only their own, so the product side's activity stays with the product side.
 */
export type ActivityScope = 'all' | 'team' | 'own';

const ACTIVITY_SCOPES: Record<Role, ActivityScope> = {
  admin: 'all',
  'accounting-head': 'own',
  'product-head': 'team',
  'product-manager': 'own',
  'product-assistant': 'own',
};

/**
 * The roles a `team` viewer manages, whose entries they see besides their own. The Product Head
 * sees their Product Managers and Product Assistants, and earlier Product Heads (so grants,
 * resets and resignations made before a transfer stay visible), including entries written before
 * the product roles existed, which keep the retired 'product-team' role.
 */
const TEAM_ROLES: Record<Role, readonly string[]> = {
  admin: [],
  'accounting-head': [],
  'product-head': ['product-head', 'product-manager', 'product-assistant', 'product-team'],
  'product-manager': [],
  'product-assistant': [],
};

export function activityScope(role: Role): ActivityScope {
  return ACTIVITY_SCOPES[role];
}

/** Roles as stored on log entries, so retired roles can be included. */
export function teamRoles(role: Role): readonly string[] {
  return TEAM_ROLES[role];
}

/**
 * Who sees which price books someone tried outside their access, and the IP addresses of price
 * book entries: Admins and the Product Head. To anyone else, the person who tried included, such
 * an attempt is only "Price book not found."
 */
export function seesAccessAttempts(role: Role): boolean {
  return role === 'admin' || role === 'product-head';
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

/** Roles that no longer exist but still appear on older activity log entries. */
const RETIRED_ROLE_LABELS: Record<string, string> = { 'product-team': 'Product Team' };

/** A role's label for display, including retired roles; '' for none. */
export function roleLabel(role: string | null | undefined): string {
  return role ? (ROLE_LABELS[role as Role] ?? RETIRED_ROLE_LABELS[role] ?? role) : '';
}
