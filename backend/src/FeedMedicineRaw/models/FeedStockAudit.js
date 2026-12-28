import mongoose from 'mongoose';

const feedStockAuditItemSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    itemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedMedRawMaster',
      default: null,
    },
    stockCategory: {
      type: String,
      enum: ['RAW_MATERIAL', 'FEED_MEDICINE'],
      required: true,
    },
    name: { type: String, required: true, trim: true },
    packSize: { type: Number, default: 1 },
    unit: { type: String, default: 'kg', trim: true },
    openingQuantity: { type: Number, default: 0 },
    receivedQuantity: { type: Number, default: 0 },
    issuedQuantity: { type: Number, default: 0 },
    closingQuantity: { type: Number, default: 0 },
    physicalQuantity: { type: Number, default: null },
    difference: { type: Number, default: 0 },
    approvedDelta: { type: Number, default: 0 },
  },
  { _id: false }
);

const feedStockAuditSchema = new mongoose.Schema(
  {
    farm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: true,
      index: true,
    },
    date: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'],
      default: 'PENDING_APPROVAL',
    },
    items: {
      type: [feedStockAuditItemSchema],
      default: [],
    },
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    submittedByName: {
      type: String,
      trim: true,
      default: '',
    },
    submittedAt: {
      type: Date,
      default: null,
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    approvedByName: {
      type: String,
      trim: true,
      default: '',
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true }
);

feedStockAuditSchema.index({ farm: 1, date: 1 }, { unique: true });

export default mongoose.model('FeedStockAudit', feedStockAuditSchema);
