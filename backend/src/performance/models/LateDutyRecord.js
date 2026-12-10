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
    dutyDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    relaxationDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
      index: true,
    },
    configuredRelaxationMinutes: {
      type: Number,
      default: 60,
      min: 0,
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

// Prevent duplicate late-duty records for the same worker, firm, and duty date
schema.index({ firm: 1, worker: 1, dutyDate: 1 }, { unique: true });

export default mongoose.model('LateDutyRecord', schema);
