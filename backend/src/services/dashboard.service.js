import prisma from '../config/database.js'
import { WebhookStatus } from '@prisma/client'
import { getWorkspaceUsage } from './usage.service.js'

export async function getDashboard(workspaceId) {
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const day = 86400000
  const start = new Date(today.getTime() - 6 * day)
  const end = new Date(today.getTime() + day)
  // Prisma stores the timestamps as UTC in PostgreSQL timestamp columns.
  const [usage, groups, daily] = await Promise.all([
    getWorkspaceUsage(workspaceId),
    prisma.webhookDelivery.groupBy({ by: ['status'], where: { workspaceId }, _count: true }),
    prisma.$queryRaw`
      SELECT to_char("endedAt", 'YYYY-MM-DD') AS date, count(*)::int AS calls,
             sum("durationSeconds")::text AS seconds
      FROM "Call"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "endedAt" >= ${start} AND "endedAt" < ${end}
      GROUP BY 1`,
  ])
  const counts = Object.fromEntries(Object.values(WebhookStatus).map(status => [status, 0]))
  for (const group of groups) counts[group.status] = group._count
  const activity = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(start.getTime() + index * day).toISOString().slice(0, 10)
    return daily.find(row => row.date === date) ?? { date, calls: 0, seconds: '0' }
  })
  return { usage, counts, activity }
}
