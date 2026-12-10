import mongoose from 'mongoose';

const attendanceExceptionReviewSchema = new mongoose.Schema(
  {
    firm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: true,
    },
    worker: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AttendanceWorker',
      required: true,
    },
    date: {
      type: String,
      required: true, // YYYY-MM-DD (Asia/Kolkata)
    },
    decision: {
      type: String,
      enum: ['P', 'HD', 'A', 'KEEP'],
      required: true,
    },
    workedMinutesBefore: {
      type: Number,
      default: 0,
    },
    workedMinutesAfter: {
      type: Number,
      default: 0,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    reviewedByName: {
      type: String,
      default: '',
    },
    reviewedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

attendanceExceptionReviewSchema.index(
  { firm: 1, worker: 1, date: 1 },
  { unique: true }
);
attendanceExceptionReviewSchema.index({ date: 1, firm: 1 });

export default mongoose.model(
  'AttendanceExceptionReview',
  attendanceExceptionReviewSchema
);
