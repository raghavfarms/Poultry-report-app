import express from 'express';
import {
  createFlock,
  getFlocks,
  getFlockById,
  updateFlock,
  updateFlockStatus,
} from '../controllers/flockController.js';
import { protect } from '../../middleware/auth.js';

const router = express.Router();

// Protect all routes — only authenticated users can access
router.use(protect);

// 1. GET /api/feed-med-raw/flocks & POST /api/feed-med-raw/flocks
router.route('/')
  .get(getFlocks)
  .post(createFlock);

// 2. GET /api/feed-med-raw/flocks/:id & PUT /api/feed-med-raw/flocks/:id
router.route('/:id')
  .get(getFlockById)
  .put(updateFlock);

// 3. PATCH /api/feed-med-raw/flocks/:id/status
router.patch('/:id/status', updateFlockStatus);

export default router;
