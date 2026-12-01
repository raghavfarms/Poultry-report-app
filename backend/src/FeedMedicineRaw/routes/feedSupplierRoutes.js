import express from 'express';
import {
  createFeedSupplier,
  getFeedSuppliers,
  getFeedSupplierById,
  updateFeedSupplier,
  toggleFeedSupplierStatus,
  bulkImportFeedSuppliers,
} from '../controllers/feedSupplierController.js';
import { protect } from '../../middleware/auth.js';

const router = express.Router();

// Protect all routes — only authenticated users can access
router.use(protect);

// 1. GET /api/feed-med-raw/suppliers & POST /api/feed-med-raw/suppliers
router.route('/')
  .get(getFeedSuppliers)
  .post(createFeedSupplier);

// 2. POST /api/feed-med-raw/suppliers/bulk-import
router.post('/bulk-import', bulkImportFeedSuppliers);

// 3. GET /api/feed-med-raw/suppliers/:id & PUT /api/feed-med-raw/suppliers/:id
router.route('/:id')
  .get(getFeedSupplierById)
  .put(updateFeedSupplier);

// 4. PATCH /api/feed-med-raw/suppliers/:id/status
router.patch('/:id/status', toggleFeedSupplierStatus);

export default router;
