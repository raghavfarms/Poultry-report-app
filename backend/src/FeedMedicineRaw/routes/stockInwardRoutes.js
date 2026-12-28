import express from 'express';
import {
  createStockInward,
  getStockInwards,
  cancelStockInward,
  getFarmStocks,
  updateFarmStock,
} from '../controllers/StockInwardController.js';
import { getFeedItemTraceability } from '../controllers/feedTraceController.js';
import { protect, adminOnly, requireModuleAccess } from '../../middleware/auth.js';

const router = express.Router();

router.use(protect, requireModuleAccess('feed-med-raw'));

router.get('/stock', getFarmStocks);
router.get('/trace', getFeedItemTraceability);
router.patch('/stock/:id', adminOnly, updateFarmStock);

router.route('/')
  .get(getStockInwards)
  .post(createStockInward);

router.patch('/:id/cancel', adminOnly, cancelStockInward);

export default router;