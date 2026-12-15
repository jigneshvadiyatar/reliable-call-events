import {
  getCalls,
  getCallById
} from '../services/call.service.js';

import { validateId } from '../utils/query.js';

export async function listCalls(req, res, next) {
  try {
    const result = await getCalls(
      req.workspaceId,
      req.query
    );

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getCall(req, res, next) {
  try {
    const id = validateId(req.params.id);

    const call = await getCallById(
      req.workspaceId,
      id
    );

    if (!call) {
      return res.status(404).json({
        success: false,
        message: 'Call not found'
      });
    }

    return res.status(200).json({
      data: call
    });
  } catch (error) {
    next(error);
  }
}