// Throwaway accounts for the e2e run only. The database is in-memory and discarded afterwards.
export const ADMIN = {
  name: 'E2E Admin',
  email: 'e2e-admin@example.com',
  password: 'e2e-admin-passphrase-1',
  roles: ['ADMIN'],
} as const;

export const AGENT = {
  name: 'E2E Agent',
  email: 'e2e-agent@example.com',
  password: 'e2e-agent-passphrase-1',
  roles: ['AGENT'],
} as const;

export const API_PORT = 3101;
export const DB_PORT = 27018;
export const GRAPH_PORT = 3102;
export const META_APP_SECRET = 'e2e-only-throwaway-app-secret';
export const JWT_SECRET = 'e2e-only-throwaway-secret-0123456789-abcdefghij';
