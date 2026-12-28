import express from 'express';
import {
  createDailyFlockShedEntry,
  updateDailyFlockShedEntry,
  getDailyFlockShedEntries,
  cancelDailyFlockShedEntry,
} from '../controllers/dailyFlockShedController.js';
import { protect, adminOnly, requireModuleAccess } from '../../middleware/auth.js';

const router = express.Router();

router.use(protect, requireModuleAccess('feed-med-raw'));

router.route('/')
  .get(getDailyFlockShedEntries)
  .post(createDailyFlockShedEntry);

router.put('/:id', adminOnly, updateDailyFlockShedEntry);
router.patch('/:id/cancel', adminOnly, cancelDailyFlockShedEntry);

export default router;
