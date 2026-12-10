import mongoose from 'mongoose';

const selectedIssueSchema = new mongoose.Schema(
  {
    issueType: {
      type: String,
      enum: [
        'LEFT_AFTER_LUNCH',
        'LATE_ARRIVAL',
        'ALCOHOL_VIOLATION',
        'MISBEHAVIOUR_SUPERVISOR',
        'INCOMPLETE_WORK',
        'OTHER',
      ],
      required: true,
    },
    answer: {
      type: String,
      enum: ['YES', 'NO', null],
      default: null,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    penaltyDays: {
      type: Number,
      default: 0,
      min: 0,
    },
    penaltyAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    approvalStatus: {
      type: String,
      enum: ['NONE', 'PENDING', 'APPROVED', 'REJECTED'],
      default: 'NONE',
    },
  },
  { _id: false }
);

const schema = new mongoose.Schema(
  {
    firm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: true,
      index: true,
    },
    worker: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AttendanceWorker',
      required: true,
      index: true,
    },
    workerCodeSnapshot: { type: String, required: true },
    workerNameSnapshot: { type: String, required: true },
    designationNameSnapshot: { type: String, default: '' },
    categorySnapshot: {
      type: String,
      enum: ['MALE_WORKER', 'FEMALE_WORKER', 'SUPERVISOR'],
      required: true,
    },
    date: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
      index: true,
    },
    dailyStatus: {
      type: String,
      enum: ['PENDING', 'NO_ISSUE', 'HAS_ISSUE'],
      default: 'PENDING',
      required: true,
    },
    selectedIssues: [selectedIssueSchema],
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    submittedByNameSnapshot: { type: String, default: '' },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    submittedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

// Strictly one daily register entry per worker, firm, and date
schema.index({ firm: 1, worker: 1, date: 1 }, { unique: true });
schema.index({ firm: 1, date: 1, dailyStatus: 1 });

export default mongoose.model('DailyWorkerRegister', schema);
