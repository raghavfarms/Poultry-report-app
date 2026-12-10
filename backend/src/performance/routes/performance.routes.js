import express from 'express';
import { protect, adminOnly, requireModuleAccess } from '../../middleware/auth.js';
import {
  getQuestions,
  createQuestion,
  updateQuestion,
  deleteQuestion,
  translateQuestionText,
  getGradeSalaryConfig,
  updateGradeSalaryConfig,
} from '../controllers/master.controller.js';
import {
  getDailyEvaluationMatrix,
  submitDailyEvaluation,
  setWorkerBaselineGrade,
} from '../controllers/evaluation.controller.js';
import {
  getDailyWorkerRegister,
  saveDailyWorkerRegister,
  toggleLateDutyRecords,
} from '../controllers/register.controller.js';
import { getRatingComparison } from '../controllers/comparison.controller.js';
import {
  getMonthlySalarySummary,
  reviewPenaltyTransaction,
  recordSalaryPayment,
} from '../controllers/salary.controller.js';

const router = express.Router();

// Middleware: Verify performance Tab 1 access - blocked for office view-only accounts
function dailyAccessOnly(req, res, next) {
  if (['admin', 'developer'].includes(req.user?.role) || req.user?.role !== 'office') {
    return next();
  }
  return res.status(403).json({ message: 'Daily Worker Register access is not enabled for this account.' });
}

// Middleware: Verify performance Tab 2 (Workers & Salary) view permission
function salaryViewAccessOnly(req, res, next) {
  if (
    ['admin', 'developer'].includes(req.user?.role) ||
    req.user?.permissions?.performance_salary === true ||
    req.user?.permissions?.performance_salary_view === true
  ) {
    return next();
  }
  return res.status(403).json({ message: 'Performance Salary view access required.' });
}

// Middleware: Verify performance salary management permission
function salaryAccessOnly(req, res, next) {
  if (['admin', 'developer'].includes(req.user?.role) || req.user?.permissions?.performance_salary === true) {
    return next();
  }
  return res.status(403).json({ message: 'Performance Salary access required.' });
}

// Middleware: Verify performance master configuration permission
function masterAccessOnly(req, res, next) {
  if (['admin', 'developer'].includes(req.user?.role) || req.user?.permissions?.performance_master === true) {
    return next();
  }
  return res.status(403).json({ message: 'Performance Master configuration access required.' });
}

// All performance endpoints require valid login and performance module access
router.use(protect);
router.use(requireModuleAccess('performance'));

// ==========================================
// 1. MASTER MANAGEMENT (Admin / Developer or performance_master)
// ==========================================
// Questions Master
router.get('/questions', getQuestions);
router.post('/questions', masterAccessOnly, createQuestion);
router.post('/questions/translate', masterAccessOnly, translateQuestionText);
router.put('/questions/:id', masterAccessOnly, updateQuestion);
router.delete('/questions/:id', masterAccessOnly, deleteQuestion);

// Grade & Salary Master
router.get('/config', getGradeSalaryConfig);
router.put('/config', masterAccessOnly, updateGradeSalaryConfig);

// ==========================================
// 2. TAB 1: DAILY WORKER REGISTER & LEGACY DAILY EVALUATION
// ==========================================
router.get('/register/daily', dailyAccessOnly, getDailyWorkerRegister);
router.post('/register/daily', dailyAccessOnly, saveDailyWorkerRegister);
router.post('/register/late-duty', dailyAccessOnly, toggleLateDutyRecords);

// Get Excel-style matrix data with read-only attendance status
router.get('/evaluations/daily', getDailyEvaluationMatrix);
// Submit evaluation snapshots & auto-calculate daily grades
router.post('/evaluations/daily', submitDailyEvaluation);
// Admin sets worker baseline/last month grade (First-time setup or override)
router.post('/worker-grade/baseline', adminOnly, setWorkerBaselineGrade);

// ==========================================
// 3. TAB 2: RATING COMPARISON & BIAS AUDIT (Strictly Admin / Developer Only)
// ==========================================
router.get('/evaluations/comparison', adminOnly, getRatingComparison);

// ==========================================
// 4. TAB 2: WORKERS & FIXED SALARY
// ==========================================
router.get('/salary/summary', salaryViewAccessOnly, getMonthlySalarySummary);
router.post('/penalties/:id/review', salaryAccessOnly, reviewPenaltyTransaction);
router.post('/salary/payment', salaryAccessOnly, recordSalaryPayment);

export default router;
