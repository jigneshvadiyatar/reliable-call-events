import {
  getDeliveries,
  getDeliveryById,
  replayDelivery
} from '../services/delivery.service.js';

import { validateId } from '../utils/query.js';

export async function listDeliveries(req, res, next) {
  try {
    const result = await getDeliveries(
      req.workspaceId,
      req.query
    );

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function listDeadLetters(req, res, next) {
  try {
    const result = await getDeliveries(
      req.workspaceId,
      req.query,
      'DEAD_LETTER'
    );

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getDelivery(req, res, next) {
  try {
    const id = validateId(req.params.id);

    const delivery = await getDeliveryById(
      req.workspaceId,
      id
    );

    if (!delivery) {
      return res.status(404).json({
        success: false,
        message: 'Delivery not found'
      });
    }

    return res.status(200).json({
      data: delivery
    });
  } catch (error) {
    next(error);
  }
}

export async function replayWebhook(req, res, next) {
  try {
    const id = validateId(req.params.id);

    const delivery = await replayDelivery(
      req.workspaceId,
      id
    );

    return res.status(202).json({
      success: true,
      message: 'Webhook replay scheduled successfully',
      data: delivery
    });

  } catch (error) {
    next(error);
  }
}