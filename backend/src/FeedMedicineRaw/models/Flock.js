import mongoose from 'mongoose';

// Sub-schema: Each Shed placement inside a Flock
const placementSchema = new mongoose.Schema(
  {
    shed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Shed',
      required: [true, 'Shed is required'],
    },
    farm: {             
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      default: null,
    },
    placementDate: {
      type: Date,
      required: [true, 'Start date is required'],
      default: Date.now,
    },
    // Initial Birds placed in this shed
    femaleBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
    maleBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalBirds: {
      type: Number,
      min: 0,
      default: 0,
    },

    openingMortalityFemale:{
      type: Number,
      min: 0,
      default: 0,
    },
    openingMortalityMale:{
      type:Number,
      min:0,
      default:0,
    },
    openingMortalityTotal:{
      type:Number,
      min:0,
      default:0,
    },
        dailyMortalityFemale:{
      type: Number,
      min: 0,
      default: 0,
    },
    dailyMortalityMale:{
      type:Number,
      min:0,
      default:0,
    },
    dailyMortalityTotal:{
      type:Number,
      min:0,
      default:0,
    },


    // Cumulative Mortality in this shed
    mortalityFemale: {
      type: Number,
      min: 0,
      default: 0,
    },
    mortalityMale: {
      type: Number,
      min: 0,
      default: 0,
    },
    mortalityTotal: {
      type: Number,
      min: 0,
      default: 0,
    },
    // Live / Current Birds (Initial - Cumulative Mortality)
    liveFemale: {
      type: Number,
      min: 0,
      default: 0,
    },
    liveMale: {
      type: Number,
      min: 0,
      default: 0,
    },
    liveTotal: {
      type: Number,
      min: 0,
      default: 0,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { _id: true }
);

const flockSchema = new mongoose.Schema(
  {
    // 1. Flock No (manual or auto-generated per farm, e.g. FLK-001)
    code: {
      type: String,
      required: [true, 'Flock No is required'],
      trim: true,
      uppercase: true,
      maxlength: 30,
    },
    // 2. Flock / Batch Name
    flockName: {
      type: String,
      required: [true, 'Flock name is required'],
      trim: true,
      maxlength: 120,
    },
    // 3. Farm Location (Firm ObjectId: Raghav or Sanjana)
    farm: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: [true, 'Farm is required'],
      index: true,
    },
    // 4. Optional Breed / Strain
    breed: {
      type: String,
      trim: true,
      default: '',
    },
    // 5. Start Date (Day 1 of Bird Age)
    placementDate: {
      type: Date,
      required: [true, 'Start date is required'],
      default: Date.now,
    },
    // 6. End Date (optional, set when flock closes/completes)
    endDate: {
      type: Date,
      default: null,
    },
    // 7. Current Stage (optional: Brooding, Growing, Laying, or custom)
    stage: {
      type: String,
      trim: true,
      default: '',
    },
    // 8. Multi-Shed Placements (optional on initial Flock creation; populated on BR -> BP shift)
    placements: {
      type: [placementSchema],
      default: [],
    },
    // 9. Initial Birds Totals across all sheds
    totalFemaleBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalMaleBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
     openingMortalityFemale:{
      type: Number,
      min: 0,
      default: 0,
    },
    openingMortalityMale:{
      type:Number,
      min:0,
      default:0,
    },
    openingMortalityTotal:{
      type:Number,
      min:0,
      default:0,
    },
        dailyMortalityFemale:{
      type: Number,
      min: 0,
      default: 0,
    },
    dailyMortalityMale:{
      type:Number,
      min:0,
      default:0,
    },
    dailyMortalityTotal:{
      type:Number,
      min:0,
      default:0,
    },

    // 10. Cumulative Mortality Totals across all sheds
    cumulativeMortalityFemale: {
      type: Number,
      min: 0,
      default: 0,
    },
    cumulativeMortalityMale: {
      type: Number,
      min: 0,
      default: 0,
    },
    cumulativeMortalityTotal: {
      type: Number,
      min: 0,
      default: 0,
    },
    // 11. Live / Current Birds (Initial - Cumulative Mortality)
    liveFemaleBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
    liveMaleBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
    liveTotalBirds: {
      type: Number,
      min: 0,
      default: 0,
    },
    // 12. Active flag & Lifecycle Status
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['Active', 'Completed', 'Inactive'],
      default: 'Active',
      index: true,
    },
    // 13. Link to source BR flock when shifted BR -> BP
    parentFlock: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Flock',
      default: null,
    },
    // 14. Optional Notes
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    // 14. Audit Trail
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

// Unique Flock No per farm
flockSchema.index({ farm: 1, code: 1 }, { unique: true });

export default mongoose.model('Flock', flockSchema);
