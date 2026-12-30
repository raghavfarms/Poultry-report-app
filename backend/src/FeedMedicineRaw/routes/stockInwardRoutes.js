import express from 'express';
import {
  createStockInward,
  bulkCreateStockInwards,
  getStockInwards,
  cancelStockInward,
  getFarmStocks,
  updateFarmStock,
  resetFarmTransactionData,
} from '../controllers/StockInwardController.js';
import { getFeedItemTraceability } from '../controllers/feedTraceController.js';
import {
  getFeedStockRegister,
  saveFeedStockAudit,
  approveFeedStockAudit,
  rejectFeedStockAudit,
  getPendingFeedStockAudits,
  clearFeedStockAudit,
} from '../controllers/feedRegisterController.js';
import { protect, adminOnly, requireModuleAccess } from '../../middleware/auth.js';

const router = express.Router();

router.use(protect, requireModuleAccess('feed-med-raw'));

router.get('/stock', getFarmStocks);
router.get('/register', getFeedStockRegister);
router.get('/register/audit/pending', getPendingFeedStockAudits);
router.post('/register/audit', saveFeedStockAudit);
router.delete('/register/audit', clearFeedStockAudit);
router.post('/register/audit/approve', adminOnly, approveFeedStockAudit);
router.post('/register/audit/reject', adminOnly, rejectFeedStockAudit);
router.get('/trace', getFeedItemTraceability);
router.patch('/stock/:id', adminOnly, updateFarmStock);
router.post('/reset-farm-data', adminOnly, resetFarmTransactionData);

router.post('/bulk', bulkCreateStockInwards);

router.route('/')
  .get(getStockInwards)
  .post(createStockInward);

router.patch('/:id/cancel', adminOnly, cancelStockInward);

export default router;