import prisma from '../config/database.js';
import { generateApiKey, hashApiKey } from '../utils/crypto.js';

export async function withCredentials(env, operation) {
  return prisma.$transaction(async tx => {
    // Serialize the cross-column credential check with other workspace writes.
    await tx.$executeRaw`LOCK TABLE "Workspace" IN SHARE ROW EXCLUSIVE MODE`;
    const existing = await tx.workspace.findMany({
      select: { id: true, apiKeyHash: true, providerKeyHash: true }
    });
    const used = new Set(existing.flatMap(row => [row.apiKeyHash, row.providerKeyHash]));
    for (const secret of [env.LOCAL_DEVELOPER_PASSWORD, env.LOCAL_OPERATOR_KEY].filter(Boolean)) {
      const password = hashApiKey(secret);
      if (used.has(password)) throw new Error('Developer password conflicts with a workspace credential');
      used.add(password);
    }

    function reserve(key) {
      if (!key || key.trim() !== key || used.has(hashApiKey(key))) {
        throw new Error('Missing or conflicting credential');
      }
      const hash = hashApiKey(key);
      used.add(hash);
      return hash;
    }

    return operation(tx, reserve, existing);
  });
}

export function insertWorkspace(tx, data, webhookSecret = generateApiKey()) {
  return tx.workspace.create({
    data: { ...data, webhookSecret, usage: { create: {} } },
    select: { id: true, name: true, webhookUrl: true }
  });
}
