import dotenv from 'dotenv';

dotenv.config({
  path: '.env.test',
  override: true
});

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('Test database URL is missing');
}

const database = new URL(databaseUrl);

if (
  database.pathname !== '/reliable_call_events_test' ||
  database.port !== '5542' ||
  !['localhost', '127.0.0.1'].includes(database.hostname)
) {
  throw new Error('Unsafe database configuration for tests');
}