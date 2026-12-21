import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  // Null firm means default/global config; can be overridden per firm if needed
  firm: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Firm',
    default: null,
    index: true,
  },

  // Fixed Salary Structure (applicable to Male Worker, Female Worker, A.I. Supervisor)
  fixedSalaryScale: {
    dutyDayThreshold: { type: Number, default: 25, min: 1, max: 31 },
    maleWorker: {
      fullSalary: { type: Number, default: 12000, min: 0 },
      belowThresholdSalary: { type: Number, default: 10500, min: 0 },
    },
    femaleWorker: {
      fullSalary: { type: Number, default: 9000, min: 0 },
      belowThresholdSalary: { type: Number, default: 7500, min: 0 },
    },
    aiSupervisor: {
      fullSalary: { type: Number, default: 15000, min: 0 },
      belowThresholdSalary: { type: Number, default: 14000, min: 0 },
    },
  },

  // Daily Worker Register & Penalty Policy Rules
  issuePolicy: {
    reportingDeadline: { type: String, default: '08:15' }, // HH:mm IST (Actual Backend Penalty Cutoff)
    uiReportingDeadline: { type: String, default: '08:15' }, // HH:mm IST (UI Display Deadline shown to Incharge)
    latePenaltyAmount: { type: Number, default: 50, min: 0 },
    lunchWithoutInformingPenaltyDays: { type: Number, default: 2, min: 0 },
    alcoholPenaltyDays: { type: Number, default: 3, min: 0 },
    lateDutyRelaxationMinutes: { type: Number, default: 60, min: 0 }, // Configurable morning relaxation
  },

  // Dynamic Hindi Issue Questions for Daily Worker Register
  issueQuestions: [
    {
      key: { type: String, required: true, trim: true },
      questionText: { type: String, required: true, trim: true },
      penaltyDays: { type: Number, default: 0, min: 0 },
      penaltyAmount: { type: Number, default: 0, min: 0 },
      forAbsent: { type: Boolean, default: false },
      active: { type: Boolean, default: true },
    },
  ],

  active: { type: Boolean, default: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, {
  timestamps: true,
});

export default mongoose.model('GradeSalaryConfig', schema);
