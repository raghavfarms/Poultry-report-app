import express from 'express';
import {
  createShed,
  getSheds,
  getShedById,
  updateShed,
  toggleShedStatus,
} from '../controllers/shedController.js';
import { protect } from '../../middleware/auth.js';

const router = express.Router();

// Protect all routes — only authenticated users can access
router.use(protect);

// 1. GET /api/feed-med-raw/sheds & POST /api/feed-med-raw/sheds
router.route('/')
  .get(getSheds)
  .post(createShed);

// 2. GET /api/feed-med-raw/sheds/:id & PUT /api/feed-med-raw/sheds/:id
router.route('/:id')
  .get(getShedById)
  .put(updateShed);

// 3. PATCH /api/feed-med-raw/sheds/:id/status
router.patch('/:id/status', toggleShedStatus);

export default router;
