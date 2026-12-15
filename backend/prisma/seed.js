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

async function main() {
  for (const data of workspaces) {
    const existing = await prisma.workspace.findUnique({
      where: { id: data.id }
    });

    if (existing) {
      console.log(`${data.name} already exists. Skipping.`);
      continue;
    }

    const prefix = data.name === 'ABC Hospital' ? 'HOSPITAL' : 'BANK';
    const apiKey = process.env[prefix + '_CUSTOMER_KEY'];
    const providerKey = process.env[prefix + '_PROVIDER_KEY'];
    if (!apiKey || !providerKey || apiKey === providerKey || [apiKey, providerKey].includes(process.env.LOCAL_DEVELOPER_PASSWORD)) {
      console.error('Fresh seed requires separate ' + prefix + '_CUSTOMER_KEY and ' + prefix + '_PROVIDER_KEY.');
      process.exitCode = 1;
      return;
    }
    const webhookSecret = generateApiKey();

    const workspace = await prisma.workspace.create({
      data: {
        ...data,
        apiKeyHash: hashApiKey(apiKey),
        providerKeyHash: hashApiKey(providerKey),
        webhookSecret,

        usage: {
          create: {
            totalCalls: 0,
            totalDurationSeconds: 0n
          }
        }
      }
    });

    console.log({
      workspaceId: workspace.id,
      name: workspace.name
    });
  }
}

main()
  .catch((error) => {
    console.error('Seeding failed:', error.code);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
