import 'dotenv/config';
import prisma from '../src/config/database.js';

import {
  generateApiKey,
  hashApiKey
} from '../src/utils/crypto.js';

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
  return prisma.$transaction(async tx => {
    // Serialize the cross-column credential check with other workspace writes.
    await tx.$executeRaw`LOCK TABLE "Workspace" IN SHARE ROW EXCLUSIVE MODE`;
    const existing = await tx.workspace.findMany({
      select: { id: true, apiKeyHash: true, providerKeyHash: true }
    });
    const used = new Set(existing.flatMap(row => [row.apiKeyHash, row.providerKeyHash]));
    if (env.LOCAL_DEVELOPER_PASSWORD) {
      const password = hashApiKey(env.LOCAL_DEVELOPER_PASSWORD);
      if (used.has(password)) throw new Error('Developer password conflicts with a workspace credential');
      used.add(password);
    }

    function reserve(key) {
      if (!key || key.trim() !== key || used.has(hashApiKey(key))) {
        throw new Error('Missing or conflicting seed credential');
      }
      const hash = hashApiKey(key);
      used.add(hash);
      return hash;
    }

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
      await tx.workspace.create({
        data: { ...data, webhookSecret: generateApiKey(), usage: { create: {} } }
      });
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
