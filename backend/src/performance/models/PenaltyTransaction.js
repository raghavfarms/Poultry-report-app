import mongoose from 'mongoose';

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
    categorySnapshot: {
      type: String,
      enum: ['MALE_WORKER', 'FEMALE_WORKER', 'SUPERVISOR'],
      required: true,
    },
    registerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DailyWorkerRegister',
      required: true,
      index: true,
    },
    incidentDate: {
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
    penaltyType: {
      type: String,
      enum: ['DAYS', 'AMOUNT', 'DISCIPLINARY', 'REVIEW'],
      required: true,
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
    description: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    approvalStatus: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED', 'REVERSED'],
      default: 'PENDING',
      index: true,
    },
    disciplinaryDecision: {
      type: String,
      enum: ['', 'CONTINUE', 'WARNING', 'TERMINATE'],
      default: '',
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    approvedByNameSnapshot: { type: String, default: '' },
    approvedAt: { type: Date, default: null },
    remarks: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    createdByNameSnapshot: { type: String, default: '' },
  },
  { timestamps: true }
);

// Prevent duplicate active penalty transactions for the same worker, date, and issueType
schema.index(
  { firm: 1, worker: 1, incidentDate: 1, issueType: 1 },
  {
    unique: true,
    partialFilterExpression: { approvalStatus: { $in: ['PENDING', 'APPROVED'] } },
  }
);
schema.index({ firm: 1, payrollMonth: 1, approvalStatus: 1 });

export default mongoose.model('PenaltyTransaction', schema);
