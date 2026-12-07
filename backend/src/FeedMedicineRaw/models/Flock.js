import mongoose from 'mongoose';

// Sub-schema: Each Shed placement inside a Flock
const placementSchema = new mongoose.Schema(
  {
    shed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Shed',
      required: [true, 'Shed is required'],
    },
    placementDate: {
      type: Date,
      required: [true, 'Placement date is required'],
      default: Date.now,
    },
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
    // 1. Auto-generated Flock Code per farm (e.g. FLK-001)
    code: {
      type: String,
      required: [true, 'Flock code is required'],
      trim: true,
      uppercase: true,
      maxlength: 30,
    },
    // 2. Flock / Batch Name (e.g. "Batch 14 - Cobb 400")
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
    // 5. Overall Flock Start / Placement Date (Day 1 of Bird Age)
    placementDate: {
      type: Date,
      required: [true, 'Placement date is required'],
      default: Date.now,
    },
    // 7. Current Stage (flexible: Brooding, Growing, Laying, Pre-Breeder, or custom)
    stage: {
      type: String,
      trim: true,
      default: '',
    },
    // 8. Multi-Shed Placements
    placements: {
      type: [placementSchema],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length > 0,
        message: 'At least one shed placement is required.',
      },
    },  
    // 9. Auto-calculated Grand Totals across all placed sheds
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
    // 10. Flock Lifecycle Status
    status: {
      type: String,
      enum: ['Active', 'Completed', 'Inactive'],
      default: 'Active',
      index: true,
    },
    
    // 12. Audit Trail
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

// Unique flock code per farm 
flockSchema.index({ farm: 1, code: 1 }, { unique: true });

export default mongoose.model('Flock', flockSchema);   

