import express from 'express';
import {
  createStockInward,
  getStockInwards,
  cancelStockInward,
  getFarmStocks,
  updateFarmStock,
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

router.route('/')
  .get(getStockInwards)
  .post(createStockInward);

router.patch('/:id/cancel', adminOnly, cancelStockInward);

export default router;