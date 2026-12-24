import express from 'express';
import {
  createFormulation,
  getFormulations,
  getFormulationById,
  updateFormulation,
  toggleFormulationStatus,
  bulkImportFormulations,
  deleteFormulation,
} from '../controllers/feedFormulationController.js';
import { protect, adminOnly } from '../../middleware/auth.js';

const router = express.Router();

// Protect all routes - only logged-in users can view; Admin/Developer can modify
router.use(protect);

// 1. Bulk import formulations from Excel (before /:id)
router.post('/bulk-import', adminOnly, bulkImportFormulations);

// 2. GET all formulations & POST create a new formulation
router.route('/')
  .get(getFormulations)
  .post(adminOnly, createFormulation);

// 3. GET single formulation, PUT update & DELETE unused formulation
router.route('/:id')
  .get(getFormulationById)
  .put(adminOnly, updateFormulation)
  .delete(adminOnly, deleteFormulation);

// 3. PATCH toggle active/inactive status
router.patch('/:id/toggle', adminOnly, toggleFormulationStatus);

export default router;