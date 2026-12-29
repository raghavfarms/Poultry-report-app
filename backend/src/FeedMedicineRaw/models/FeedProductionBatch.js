import mongoose from 'mongoose';

const batchAllocationSchema = new mongoose.Schema(
  {
    inwardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedStockInward',
      required: true,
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
    deductedQty: {
      type: Number,
      required: true,
      min: 0,
    },
  },
  { _id: false }
);

const ingredientUsedSchema = new mongoose.Schema(
  {
    item: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedMedRawMaster',
      required: true,
    },
    itemType: {
      type: String,
      enum: ['Raw Material', 'Feed Medicine'],
      required: true,
    },
    itemName: {
      type: String,
      required: true,
      trim: true,
    },
    recipeQty: {
      type: Number,
      required: true,
      min: 0,
    },
    usedQty: {
      type: Number,
      required: true,
      min: 0,
    },
    baseUom: {
      type: String,
      enum: ['kg', 'ltr'],
      default: 'kg',
    },
    batchAllocations: {
      type: [batchAllocationSchema],
      default: [],
    },
  },
  { _id: false }
);

const extraGeneralMedSchema = new mongoose.Schema(
  {
    medicine: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MedicineMaster',
      required: true,
    },
    medicineName: {
      type: String,
      required: true,
      trim: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0.0001,
    },
    unit: {
      type: String,
      trim: true,
      default: '',
    },
    batchNumber: {
      type: String,
      trim: true,
      default: '',
    },
    medicineIssueId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MedicineIssue',
      default: null,
    },
  },
  { _id: false }
);

const feedProductionBatchSchema = new mongoose.Schema(
  {
    batchNumber: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    productionDate: {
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
    formulation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedFormulation',
      required: [true, 'Feed Formulation recipe is required'],
      index: true,
    },
    batchTons: {
      type: Number,
      required: true,
      min: [0.5, 'Minimum feed production batch size is 0.5 Ton'],
    },
    grossProducedKg: {
      type: Number,
      min: 0,
      default: 0,
    },
    lossKg: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalProducedKg: {
      type: Number,
      required: true,
      min: 0.001,
    },
    remainingQtyKg: {
      type: Number,
      min: 0,
      default: undefined,
    },
    ingredientsUsed: {
      type: [ingredientUsedSchema],
      default: [],
    },
    extraGeneralMedicines: {
      type: [extraGeneralMedSchema],
      default: [],
    },
    preparedBy: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: ['COMPLETED', 'CANCELLED'],
      default: 'COMPLETED',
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

export default mongoose.model('FeedProductionBatch', feedProductionBatchSchema);
