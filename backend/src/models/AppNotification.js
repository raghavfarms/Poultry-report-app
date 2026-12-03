import mongoose from 'mongoose';

const appNotificationSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    body: {
      type: String,
      required: true,
      trim: true,
      maxlength: 400,
    },
    module: {
      type: String,
      default: 'general',
      trim: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['REQUEST', 'APPROVED', 'REJECTED', 'EDIT_ALERT', 'INFO'],
      default: 'INFO',
    },
    url: {
      type: String,
      default: '/',
      trim: true,
    },
    referenceModel: {
      type: String,
      default: '',
      trim: true,
    },
    referenceId: {
      type: String,
      default: '',
      trim: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdByName: {
      type: String,
      default: '',
      trim: true,
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

appNotificationSchema.index({ user: 1, createdAt: -1 });

export default mongoose.model('AppNotification', appNotificationSchema);
