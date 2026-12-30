import express from 'express';
import {
  protect,
  requireModuleAccess,
  adminOnly,
} from '../../middleware/auth.js';
import {
  getTransferDestinationFirms,
  getAvailableStockForTransfer,
  createFeedTransfer,
  getFeedTransfers,
  getPendingFeedTransfers,
  acceptFeedTransfer,
  rejectFeedTransfer,
  cancelFeedTransfer,
} from '../controllers/feedTransferController.js';

const router = express.Router();

router.use(protect);
router.use(requireModuleAccess('feed-med-raw'));

router.get('/destination-farms', getTransferDestinationFirms);
router.get('/available-stock', getAvailableStockForTransfer);
router.get('/pending', getPendingFeedTransfers);
router.get('/', getFeedTransfers);
router.post('/', createFeedTransfer);

// Strict Admin / Developer ONLY approval actions
router.patch('/:id/accept', adminOnly, acceptFeedTransfer);
router.patch('/:id/reject', adminOnly, rejectFeedTransfer);

// Requester or Admin / Developer can cancel pending outgoing request
router.patch('/:id/cancel', cancelFeedTransfer);

export default router;
