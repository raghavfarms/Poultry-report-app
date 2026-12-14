import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    firm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: true,
      index: true,
    },
    date: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
      index: true,
    },
    payrollMonth: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}$/,
      index: true,
    },
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    submittedByNameSnapshot: { type: String, default: '' },
    savedWorkersCount: { type: Number, default: 0, min: 0 },
    noIssueCount: { type: Number, default: 0, min: 0 },
    hasIssueCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

schema.index({ firm: 1, payrollMonth: 1, date: -1 });

export default mongoose.model('DailyRegisterSubmissionLog', schema);
