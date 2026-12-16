import mongoose from 'mongoose';

const farmStockSchema = new mongoose.Schema(
  {
    farm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: [true, 'Farm is required'],
      index: true,
    },
    stockCategory: {
      type: String,
      required: true,
      enum: ['RAW_MATERIAL', 'FEED_MEDICINE', 'FINISHED_FEED'],
      index: true,
    },
    item: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedMedRawMaster',
      default: null,
    },
    formulation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedFormulation',
      default: null,
    },
    // Always stored in base unit ('kg' for weight items, 'ltr' for liquids)
    currentQty: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    baseUom: {
      type: String,
      required: true,
      enum: ['kg', 'ltr'],
      default: 'kg',
    },
    lastUpdatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true }
);

farmStockSchema.index(
  { farm: 1, item: 1 },
  {
    unique: true,
    partialFilterExpression: { item: { $type: 'objectId' } },
  }
);

farmStockSchema.index(
  { farm: 1, formulation: 1 },
  {
    unique: true,
    partialFilterExpression: { formulation: { $type: 'objectId' } },
  }
);

export default mongoose.model('FarmStock', farmStockSchema);
