import 'dotenv/config';
import prisma from '../src/config/database.js';

import { withCredentials, insertWorkspace } from '../src/services/workspace.service.js';

const workspaces = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'ABC Hospital',
    webhookUrl: 'http://127.0.0.1:4000/webhooks/hospital'
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'XYZ Bank',
    webhookUrl: 'http://127.0.0.1:4000/webhooks/bank'
  }
];

export async function seedWorkspaces(env = process.env) {
  return withCredentials(env, async (tx, reserve, existing) => {
    const pending = workspaces.filter(data => !existing.some(row => row.id === data.id))
      .map(data => {
        const prefix = data.name === 'ABC Hospital' ? 'HOSPITAL' : 'BANK';
        return {
          ...data,
          apiKeyHash: reserve(env[prefix + '_CUSTOMER_KEY']),
          providerKeyHash: reserve(env[prefix + '_PROVIDER_KEY'])
        };
      });

    for (const data of pending) {
      await insertWorkspace(tx, data);
    }
    return pending.map(row => row.name);
  });
}

if (import.meta.main) {
  try {
    const created = await seedWorkspaces();
    console.log(created.length ? 'Created ' + created.join(', ') : 'Existing workspaces preserved.');
  } catch (error) {
    console.error('Seeding failed. Check database and distinct seed credentials.', error.code || '');
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
