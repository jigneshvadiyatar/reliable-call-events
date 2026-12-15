import {
  getWorkspaceUsage
} from '../services/usage.service.js';

export async function getUsage(req, res, next) {
  try {
    const usage = await getWorkspaceUsage(
      req.workspaceId
    );

    if (!usage) {
      return res.status(404).json({
        success: false,
        message: 'Usage record not found'
      });
    }

    return res.status(200).json({
      data: usage
    });
  } catch (error) {
    next(error);
  }
}