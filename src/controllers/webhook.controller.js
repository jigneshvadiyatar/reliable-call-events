import { callCompletedSchema } from '../utils/validation.js';
import { processCallEvent } from '../services/call.service.js';

export async function receiveCallEvent(req, res, next) {
  try {
    const validation = callCompletedSchema.safeParse(req.body);

    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: 'Invalid webhook payload',
        errors: validation.error.issues
      });
    }

    const event = validation.data;

    if (
      event.workspaceId &&
      event.workspaceId !== req.workspaceId
    ) {
      return res.status(403).json({
        success: false,
        message: 'Workspace access denied'
      });
    }

    const result = await processCallEvent(
      req.workspaceId,
      event
    );

    return res.status(result.duplicate ? 200 : 201).json({
      data: {
        id: result.call.id,
        providerCallId: result.call.providerCallId
      },
      duplicate: result.duplicate
    });

  } catch (error) {
    next(error);
  }
}