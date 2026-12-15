import { Router } from 'express';

import {
  authenticateCustomer
} from '../middlewares/auth.js';

import {
  listCalls,
  getCall
} from '../controllers/call.controller.js';

const router = Router();

router.use(authenticateCustomer);

router.get('/', listCalls);
router.get('/:id', getCall);

export default router;