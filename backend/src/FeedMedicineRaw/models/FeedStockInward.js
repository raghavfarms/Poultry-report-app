import mongoose from 'mongoose';

const feedStockInwardSchema = new mongoose.Schema(
  {
    inwardNumber: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    inwardDate: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,
    },
 
    farm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: [true, 'Farm is required'],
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
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedSupplier',
      default: null,
    },
    quantity: {
      type: Number,
      required: true,
      min: [0.001, 'Quantity must be greater than 0'],
    },
    uom: {
      type: String,
      required: true,
      enum: ['kg', 'ltr', 'gm', 'ml', 'ton'],
    },
    baseQty: {
      type: Number,
      required: true,
      min: 0.0001,
    },
    baseUom: {
      type: String,
      required: true,
      enum: ['kg', 'ltr'],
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
    receiverName: {
      type: String,
      trim: true,
      default: '',
    },

    status: {
      type: String,
      enum: ['ACTIVE', 'CANCELLED'],
      default: 'ACTIVE',
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  { timestamps: true }
);

export default mongoose.model('FeedStockInward', feedStockInwardSchema);