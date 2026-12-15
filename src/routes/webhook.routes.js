import { Router } from 'express';

import {
  authenticateProvider
} from '../middlewares/auth.js';

import {
  receiveCallEvent
} from '../controllers/webhook.controller.js';

const router = Router();

router.post(
  '/provider',
  authenticateProvider,
  receiveCallEvent
);

export default router;