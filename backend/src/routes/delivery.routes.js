
import { Router } from 'express';

import {
  authenticateCustomer
} from '../middlewares/auth.js';

import {
  listDeliveries,
  listDeadLetters,
  getDelivery,
  replayWebhook
} from '../controllers/delivery.controller.js';

const router = Router();

router.use(authenticateCustomer);

router.get('/', listDeliveries);

router.get('/dead-letter', listDeadLetters);

router.get('/:id', getDelivery);

router.post('/:id/replay', replayWebhook);

export default router;
