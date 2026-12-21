import { UserAccount } from './user-accounts';

/** A seed account with its demo password; the password is hashed before it is stored. */
export interface SeedUser extends UserAccount {
  password: string;
}

/**
 * The demo accounts, for development (`npm run db:seed:demo`) and the tests. Their passwords are
 * public (README, "Demo accounts for development and tests"): a real installation starts with the
 * one Admin that `npm run db:setup` creates instead.
 */
export const SEED_USERS: readonly SeedUser[] = [
  {
    id: 'u-1',
    username: 'admin',
    displayName: 'Demo Admin',
    password: 'Admin123!',
    role: 'admin',
    active: true,
    resignedAt: null,
    access: null,
  },
  {
    id: 'u-2',
    username: 'accounting',
    displayName: 'Demo Accountant',
    password: 'Accounting123!',
    role: 'accounting-head',
    active: true,
    resignedAt: null,
    access: null,
  },
  {
    id: 'u-3',
    username: 'productteam',
    displayName: 'Demo Product Head',
    password: 'Product123!',
    role: 'product-head',
    active: true,
    resignedAt: null,
    access: null,
  },
  {
    id: 'u-4',
    username: 'productmanager',
    displayName: 'Demo Product Manager',
    password: 'ProductManager123!',
    role: 'product-manager',
    active: true,
    resignedAt: null,
    access: { types: ['PL'], priceIds: [] },
  },
  {
    id: 'u-5',
    username: 'productassistant',
    displayName: 'Demo Product Assistant',
    password: 'ProductAssistant123!',
    role: 'product-assistant',
    active: true,
    resignedAt: null,
    access: { types: [], priceIds: ['PL000013'] },
  },
];
