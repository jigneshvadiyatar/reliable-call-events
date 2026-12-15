import { z } from 'zod';

export const callCompletedSchema = z.object({
  eventId: z.string().trim().min(1).max(255),

  eventType: z.literal('call.completed'),

  callId: z.string().trim().min(1).max(255),

  workspaceId: z.string().uuid().optional(),

  durationSeconds: z.number()
    .int()
    .min(0)
    .max(2147483647),

  startedAt: z.string().datetime({ offset: true }),

  endedAt: z.string().datetime({ offset: true })

}).refine(
  (data) => new Date(data.endedAt) >= new Date(data.startedAt),
  {
    message: 'endedAt must be greater than or equal to startedAt',
    path: ['endedAt']
  }
);