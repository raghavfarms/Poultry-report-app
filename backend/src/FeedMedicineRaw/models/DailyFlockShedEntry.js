import mongoose from 'mongoose';

const feedBatchAllocationSchema = new mongoose.Schema(
  {
    productionBatch: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedProductionBatch',
      required: true,
    },
    batchNumber: {
      type: String,
      trim: true,
      default: '',
    },
    deductedQtyKg: {
      type: Number,
      required: true,
      min: 0,
    },
  },
  { _id: false }
);

const shedFeedMortalityLineSchema = new mongoose.Schema(
  {
    shed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Shed',
      default: null,
    },
    shedName: {
      type: String,
      required: true,
      trim: true,
    },
    formulation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedFormulation',
      default: null,
    },
    feedName: {
      type: String,
      trim: true,
      default: '',
    },
    feedQtyKg: {
      type: Number,
      min: 0,
      default: 0,
    },
    feedBatchAllocations: {
      type: [feedBatchAllocationSchema],
      default: [],
    },
    maleFormulation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FeedFormulation',
      default: null,
    },
    maleFeedName: {
      type: String,
      trim: true,
      default: '',
    },
    maleFeedQtyKg: {
      type: Number,
      min: 0,
      default: 0,
    },
    maleFeedBatchAllocations: {
      type: [feedBatchAllocationSchema],
      default: [],
    },
    femaleMortality: {
      type: Number,
      min: 0,
      default: 0,
    },
    maleMortality: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalMortality: {
      type: Number,
      min: 0,
      default: 0,
    },
    liveFemaleAfter: {
      type: Number,
      min: 0,
      default: 0,
    },
    liveMaleAfter: {
      type: Number,
      min: 0,
      default: 0,
    },
    liveBirdsAfter: {
      type: Number,
      min: 0,
      default: 0,
    },
    avgFeedPerBirdGm: {
      type: Number,
      min: 0,
      default: 0,
    },
    femaleAvgGm: {
      type: Number,
      min: 0,
      default: 0,
    },
    maleAvgGm: {
      type: Number,
      min: 0,
      default: 0,
    },
  },
  { _id: false }
);

const dailyFlockShedEntrySchema = new mongoose.Schema(
  {
    entryNumber: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    entryDate: {
      type: String,
      required: true,
      default: () => new Date().toISOString().slice(0, 10),
      index: true,
    },
    farm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: [true, 'Farm is required'],
      index: true,
    },
    flock: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Flock',
      required: [true, 'Flock is required'],
      index: true,
    },
    flockCode: {
      type: String,
      trim: true,
      default: '',
    },
    flockName: {
      type: String,
      trim: true,
      default: '',
    },
    shedEntries: {
      type: [shedFeedMortalityLineSchema],
      default: [],
    },
    totalFeedKg: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalFemaleMortality: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalMaleMortality: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalMortality: {
      type: Number,
      min: 0,
      default: 0,
    },
    recordedByName: {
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

export default mongoose.model('DailyFlockShedEntry', dailyFlockShedEntrySchema);
