import prisma from '../src/config/database.js';

import {
  generateApiKey,
  hashApiKey
} from '../src/utils/crypto.js';

const workspaces = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'ABC Hospital',
    webhookUrl: 'http://localhost:4000/webhooks/hospital'
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'XYZ Bank',
    webhookUrl: 'http://localhost:4000/webhooks/bank'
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

    const apiKey = generateApiKey();
    const providerKey = generateApiKey();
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
      name: workspace.name,
      apiKey,
      providerKey,
      webhookSecret
    });
  }
}

main()
  .catch((error) => {
    console.error('Seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });