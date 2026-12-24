import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Prevent accidental hosted PostgreSQL connections via dotenv/config in Vitest runs.
if (process.env.PMS_ALLOW_HOSTED_PG_TEST !== '1') {
  process.env.DATABASE_URL = '';
  process.env.SUPABASE_DB_URL = '';
}

// Unmount React trees after every test so the jsdom document stays clean.
afterEach(() => {
  cleanup();
});