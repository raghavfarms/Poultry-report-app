import express from 'express';
import {
  createFlock,
  getFlocks,
  getFlockById,
  updateFlock,
  updateFlockStatus,
  assignFlockToSheds,
  shiftBrToBp,
  deleteFlock,
} from '../controllers/flockController.js';
import { protect } from '../../middleware/auth.js';

const router = express.Router();

// Protect all routes — only authenticated users can access
router.use(protect);

// 1. GET /api/feed-med-raw/flocks & POST /api/feed-med-raw/flocks
router.route('/')
  .get(getFlocks)
  .post(createFlock);

// 2. GET /api/feed-med-raw/flocks/:id, PUT, DELETE
router.route('/:id')
  .get(getFlockById)
  .put(updateFlock)
  .delete(deleteFlock);

// 3. PATCH /api/feed-med-raw/flocks/:id/status
router.patch('/:id/status', updateFlockStatus);

// 4. POST /api/feed-med-raw/flocks/:id/assign-sheds (Same flock placement into sheds)
router.post('/:id/assign-sheds', assignFlockToSheds);

// 5. POST /api/feed-med-raw/flocks/:id/shift-bp
router.post('/:id/shift-bp', shiftBrToBp);

export default router;
