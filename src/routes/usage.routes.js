import { Router } from 'express';

import {
  authenticateCustomer
} from '../middlewares/auth.js';

import {
  getUsage
} from '../controllers/usage.controller.js';

const router = Router();

router.get(
  '/',
  authenticateCustomer,
  getUsage
);

export default router;