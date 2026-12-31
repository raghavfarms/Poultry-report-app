import mongoose from 'mongoose';

const feedStockTransferSchema = new mongoose.Schema(
  {
    transferNumber: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    transferDate: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,
    },
    fromFarm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: [true, 'Source farm is required'],
      index: true,
    },
    toFarm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: [true, 'Destination farm is required'],
      index: true,
    },
    stockCategory: {
      type: String,
      required: true,
      enum: ['RAW_MATERIAL', 'FEED_MEDICINE'],
      index: true,
    },
    item: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedMedRawMaster',
      required: [true, 'Item is required'],
      index: true,
    },
    itemType: {
      type: String,
      required: true,
      enum: ['Raw Material', 'Feed Medicine'],
    },
    sourceInward: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedStockInward',
      default: null,
    },
    destinationInward: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedStockInward',
      default: null,
    },
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedSupplier',
      default: null,
    },
    batchNumber: {
      type: String,
      trim: true,
      default: '',
    },
    expiryDate: {
      type: String,
      trim: true,
      default: '',
    },
    quantity: {
      type: Number,
      required: true,
      min: [0.0001, 'Transfer quantity must be greater than 0'],
    },
    baseUom: {
      type: String,
      required: true,
      enum: ['kg', 'ltr'],
    },
    status: {
      type: String,
      enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED'],
      default: 'PENDING',
      index: true,
    },
    stockHeldWithoutDeduction: {
      type: Boolean,
      default: true,
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: '',
    },
    transportDetails: {
      carriedBy: { type: String, trim: true, default: '' },
      notes: { type: String, trim: true, default: '' },
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    requestedByName: {
      type: String,
      trim: true,
      default: '',
    },
    actionedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    actionedByName: {
      type: String,
      trim: true,
      default: '',
    },
    actionedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

feedStockTransferSchema.index({ fromFarm: 1, status: 1, createdAt: -1 });
feedStockTransferSchema.index({ toFarm: 1, status: 1, createdAt: -1 });

export default mongoose.model('FeedStockTransfer', feedStockTransferSchema);
