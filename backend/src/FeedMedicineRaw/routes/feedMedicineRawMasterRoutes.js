import express from 'express';
import {
  createFeedItem,
  getFeedItems,
  getFeedItemById,
  updateFeedItem,
  toggleFeedItemStatus,
  bulkImportFeedItems,
} from '../controllers/feedMedicineRawMasterController.js';
import { protect, adminOnly } from '../../middleware/auth.js';

const router = express.Router();

// Protect all routes with authentication middleware
router.use(protect);

// 1. GET all feed items (with search/filters) & POST create new feed item
router.route('/')
  .get(getFeedItems)
  .post(adminOnly, createFeedItem);

// 2. POST /bulk-import - Bulk import items from Excel
router.post('/bulk-import', adminOnly, bulkImportFeedItems);

// 3. GET single feed item by ID & PUT update feed item
router.route('/:id')
  .get(getFeedItemById)
  .put(adminOnly, updateFeedItem);

// 4. PATCH /:id/toggle - Toggle active/inactive status
router.patch('/:id/toggle', adminOnly, toggleFeedItemStatus);
 
export default router;