import express from 'express';
import {
  createProductionBatch,
  getProductionBatches,
  cancelProductionBatch,
} from '../controllers/feedProductionController.js';
import { protect, adminOnly, requireModuleAccess } from '../../middleware/auth.js';

const router = express.Router();

router.use(protect, requireModuleAccess('feed-med-raw'));

router.route('/')
  .get(getProductionBatches)
  .post(createProductionBatch);

router.patch('/:id/cancel', adminOnly, cancelProductionBatch);

export default router;
