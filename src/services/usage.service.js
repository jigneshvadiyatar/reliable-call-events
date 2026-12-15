import prisma from '../config/database.js';

export async function getWorkspaceUsage(workspaceId) {
  const usage = await prisma.workspaceUsage.findUnique({
    where: {
      workspaceId
    }
  });

  if (!usage) {
    return null;
  }

  return {
    workspaceId: usage.workspaceId,
    totalCalls: usage.totalCalls,
    totalDurationSeconds:
      usage.totalDurationSeconds.toString(),
    updatedAt: usage.updatedAt
  };
}