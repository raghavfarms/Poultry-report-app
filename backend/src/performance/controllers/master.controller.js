import PerformanceQuestion from '../models/PerformanceQuestion.js';
import GradeSalaryConfig from '../models/GradeSalaryConfig.js';
import { badRequest, notFoundError } from '../../utils/http.js';
import { convertToHindi } from '../utils/hindiTranslator.js';

// ==========================================
// 1. QUESTIONS MASTER (Legacy - preserved for historical reference)
// ==========================================

export async function getQuestions(req, res) {
  const { firmId, includeInactive } = req.query;
  const filter = {};

  if (includeInactive !== 'true') {
    filter.active = true;
  }

  let questions = await PerformanceQuestion.find(filter)
    .sort({ displayOrder: 1, createdAt: 1 })
    .lean();

  if (firmId && firmId !== 'all') {
    // Filter questions applicable to this firm or ALL
    questions = questions.filter(
      (q) => q.firmApplicability === 'ALL' || String(q.firmApplicability) === String(firmId)
    );
  }

  res.json({ success: true, questions });
}

export async function createQuestion(req, res) {
  const { questionText, displayOrder, firmApplicability, weight, isCriticalViolation, appliesToHalfDay, autoTranslate } = req.body;

  if (!questionText || !questionText.trim()) {
    throw badRequest('Question text is required.');
  }

  let textToSave = questionText.trim();
  if (autoTranslate === true) {
    textToSave = await convertToHindi(textToSave);
  }

  const question = await PerformanceQuestion.create({
    questionText: textToSave,
    displayOrder: Number(displayOrder) || 0,
    firmApplicability: firmApplicability || 'ALL',
    weight: Number(weight) || 1,
    isCriticalViolation: Boolean(isCriticalViolation),
    appliesToHalfDay: appliesToHalfDay !== false,
    createdBy: req.user._id,
  });

  res.status(201).json({ success: true, question });
}

export async function updateQuestion(req, res) {
  const { id } = req.params;
  const existing = await PerformanceQuestion.findById(id);
  if (!existing) throw notFoundError('Question not found.');

  const updateFields = { ...req.body, updatedBy: req.user._id };
  if (updateFields.questionText && req.body.autoTranslate === true) {
    updateFields.questionText = await convertToHindi(updateFields.questionText.trim());
  }

  const question = await PerformanceQuestion.findByIdAndUpdate(id, updateFields, {
    new: true,
    runValidators: true,
  });

  res.json({ success: true, question });
}

// Quick live translation preview helper
export async function translateQuestionText(req, res) {
  const { text } = req.body;
  if (!text || !text.trim()) {
    return res.json({ success: true, text: '' });
  }
  const hindi = await convertToHindi(text.trim());
  res.json({ success: true, text: hindi });
}

export async function deleteQuestion(req, res) {
  const { id } = req.params;
  const existing = await PerformanceQuestion.findById(id);
  if (!existing) throw notFoundError('Question not found.');

  await PerformanceQuestion.findByIdAndDelete(id);
  res.json({ success: true, message: 'Question deleted permanently from database.' });
}

// ==========================================
// 2. FIXED SALARY & POLICY MASTER
// ==========================================

const DEFAULT_FIXED_SALARY_SCALE = {
  dutyDayThreshold: 25,
  maleWorker: { fullSalary: 12000, belowThresholdSalary: 10500 },
  femaleWorker: { fullSalary: 9000, belowThresholdSalary: 7500 },
  aiSupervisor: { fullSalary: 15000, belowThresholdSalary: 14000 },
};

const DEFAULT_ISSUE_POLICY = {
  reportingDeadline: '08:15',
  latePenaltyAmount: 50,
  lunchWithoutInformingPenaltyDays: 2,
  alcoholPenaltyDays: 3,
  lateDutyRelaxationMinutes: 60,
};

export async function getGradeSalaryConfig(req, res) {
  const { firmId } = req.query;
  const filter = firmId && firmId !== 'all' ? { firm: firmId, active: true } : { firm: null, active: true };

  let config = await GradeSalaryConfig.findOne(filter).lean();

  if (!config) {
    config = await GradeSalaryConfig.create({
      firm: firmId && firmId !== 'all' ? firmId : null,
      fixedSalaryScale: DEFAULT_FIXED_SALARY_SCALE,
      issuePolicy: DEFAULT_ISSUE_POLICY,
      updatedBy: req.user._id,
    });
    config = config.toObject();
  }

  config.fixedSalaryScale = {
    dutyDayThreshold: config.fixedSalaryScale?.dutyDayThreshold ?? 25,
    maleWorker: { ...DEFAULT_FIXED_SALARY_SCALE.maleWorker, ...(config.fixedSalaryScale?.maleWorker || {}) },
    femaleWorker: { ...DEFAULT_FIXED_SALARY_SCALE.femaleWorker, ...(config.fixedSalaryScale?.femaleWorker || {}) },
    aiSupervisor: { ...DEFAULT_FIXED_SALARY_SCALE.aiSupervisor, ...(config.fixedSalaryScale?.aiSupervisor || {}) },
  };
  config.issuePolicy = {
    ...DEFAULT_ISSUE_POLICY,
    ...(config.issuePolicy || {}),
  };

  res.json({
    success: true,
    config,
  });
}

export async function updateGradeSalaryConfig(req, res) {
  const { firmId } = req.query;
  const filter = firmId && firmId !== 'all' ? { firm: firmId } : { firm: null };

  const updated = await GradeSalaryConfig.findOneAndUpdate(
    filter,
    { ...req.body, updatedBy: req.user._id },
    { new: true, upsert: true, runValidators: true }
  );

  res.json({ success: true, config: updated });
}