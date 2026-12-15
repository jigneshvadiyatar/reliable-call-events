import { afterAll, beforeEach, expect, it } from 'vitest';
import prisma from '../src/config/database.js';
import { generateApiKey } from '../src/utils/crypto.js';
import { seedWorkspaces } from '../prisma/seed.js';
import { clearTestData, createWorkspace } from './helpers.js';

const env = {
  HOSPITAL_CUSTOMER_KEY: generateApiKey(), HOSPITAL_PROVIDER_KEY: generateApiKey(),
  BANK_CUSTOMER_KEY: generateApiKey(), BANK_PROVIDER_KEY: generateApiKey(),
  LOCAL_DEVELOPER_PASSWORD: generateApiKey()
};

beforeEach(clearTestData);
afterAll(async () => {
  await clearTestData();
  await prisma.$disconnect();
});

it('rejects incomplete and overlapping credentials before provisioning either workspace', async () => {
  for (const patch of [
    { BANK_PROVIDER_KEY: '' }, { BANK_CUSTOMER_KEY: ' ' },
    { HOSPITAL_PROVIDER_KEY: env.HOSPITAL_CUSTOMER_KEY },
    { BANK_CUSTOMER_KEY: env.HOSPITAL_CUSTOMER_KEY },
    { BANK_PROVIDER_KEY: env.HOSPITAL_PROVIDER_KEY },
    { BANK_PROVIDER_KEY: env.HOSPITAL_CUSTOMER_KEY },
    { BANK_CUSTOMER_KEY: env.HOSPITAL_PROVIDER_KEY },
    { BANK_PROVIDER_KEY: env.LOCAL_DEVELOPER_PASSWORD },
    { HOSPITAL_CUSTOMER_KEY: env.LOCAL_DEVELOPER_PASSWORD }
  ]) {
    await expect(seedWorkspaces({ ...env, ...patch })).rejects.toThrow(/credential/);
    expect(await prisma.workspace.count()).toBe(0);
    expect(await prisma.workspaceUsage.count()).toBe(0);
  }
});

it('checks both existing key types and preserves credentials on repeat seeds', async () => {
  const other = await createWorkspace('existing');
  for (const patch of [
    { BANK_CUSTOMER_KEY: other.providerKey }, { HOSPITAL_PROVIDER_KEY: other.apiKey },
    { LOCAL_DEVELOPER_PASSWORD: other.apiKey }
  ]) {
    await expect(seedWorkspaces({ ...env, ...patch })).rejects.toThrow(/credential/);
    expect(await prisma.workspace.count()).toBe(1);
  }
  const results = await Promise.all([seedWorkspaces(env), seedWorkspaces(env)]);
  expect(results.flat().length).toBe(2);
  const before = await prisma.workspace.findMany({ orderBy: { id: 'asc' } });
  expect(await seedWorkspaces({})).toEqual([]);
  expect(await prisma.workspaceUsage.count()).toBe(3);
  const after = await prisma.workspace.findMany({ orderBy: { id: 'asc' } });
  expect(JSON.stringify(after) === JSON.stringify(before)).toBe(true);
});
