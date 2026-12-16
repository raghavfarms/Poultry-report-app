import express from 'express';
import {
  createStockInward,
  getStockInwards,
  cancelStockInward,
  getFarmStocks,
} from '../controllers/StockInwardController.js';
import { protect, adminOnly, requireModuleAccess } from '../../middleware/auth.js';

const router = express.Router();

router.use(protect, requireModuleAccess('feed-med-raw'));

router.get('/stock', getFarmStocks);

router.route('/')
  .get(getStockInwards)
  .post(createStockInward);

router.patch('/:id/cancel', adminOnly, cancelStockInward);

export default router;