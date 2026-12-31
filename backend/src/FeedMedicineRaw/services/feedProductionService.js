import mongoose from 'mongoose';
import FeedProductionBatch from '../models/FeedProductionBatch.js';
import FarmStock from '../models/FarmStock.js';
import FeedStockInward from '../models/FeedStockInward.js';
import MedicineMaster from '../../medicine/models/MedicineMaster.js';
import MedicineBatch from '../../medicine/models/MedicineBatch.js';
import MedicineIssue from '../../medicine/models/MedicineIssue.js';
import MedicineTransaction from '../../medicine/models/MedicineTransaction.js';
import { toBaseQuantity } from './stockUnitService.js';
import { getPendingTransferHolds } from './transferHoldService.js';

function createHttpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Generates sequential FeedMill batch numbers: FPB-0001, FPB-0002, ...
 */
export async function getNextProductionBatchNumber() {
  const last = await FeedProductionBatch.findOne({ batchNumber: /^FPB-\d+$/ })
    .sort({ createdAt: -1 })
    .select('batchNumber')
    .lean();

  if (!last?.batchNumber) return 'FPB-0001';

  const lastNum = parseInt(last.batchNumber.replace('FPB-', ''), 10);
  const nextNum = (Number.isNaN(lastNum) ? 0 : lastNum) + 1;
  return `FPB-${String(nextNum).padStart(4, '0')}`;
}

async function getNextGeneralMedIssueNumber() {
  const year = new Date().getFullYear();
  const prefix = `ISS-${year}-`;
  const lastIssue = await MedicineIssue.findOne({ issueNumber: new RegExp(`^${prefix}`) })
    .sort({ issueNumber: -1 })
    .select('issueNumber')
    .lean();

  let nextSeq = 1;
  if (lastIssue?.issueNumber) {
    const parsed = parseInt(lastIssue.issueNumber.replace(prefix, ''), 10);
    if (!Number.isNaN(parsed)) nextSeq = parsed + 1;
  }
  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

/**
 * Scales every item in a Feed Formulation recipe by `batchTons`
 * and normalizes quantities into base units ('kg' / 'ltr').
 */
export function calculateScaledIngredients(formulation, batchTons) {
  const targetKg = Number(formulation.targetBatchSize) || 1000;
  const totalProducedKg = Number(batchTons) * 1000;
  const scaleFactor = totalProducedKg / targetKg;

  return (formulation.items || []).map((it) => {
    const rawScaledQty = Number((Number(it.quantity || 0) * scaleFactor).toFixed(4));
    const { baseQty, baseUom } = toBaseQuantity(rawScaledQty, it.uom || 'kg');

    return {
      item: it.itemId,
      itemType: it.itemType,
      itemName: it.itemName,
      recipeQty: Number(it.quantity) || 0,
      usedQty: baseQty,
      baseUom,
      batchAllocations: [],
    };
  });
}

/**
 * Verifies ALL scaled ingredients (and non-expired Feed Medicine batches)
 * have enough stock BEFORE deducting anything (all-or-nothing check).
 */
export async function verifyIngredientsStockAvailable(farmId, scaledIngredients) {
  const itemIds = scaledIngredients.map((i) => i.item);
  const [stocks, holds] = await Promise.all([
    FarmStock.find({
      farm: farmId,
      item: { $in: itemIds },
    })
      .select('item currentQty')
      .lean(),
    getPendingTransferHolds(farmId),
  ]);

  const { holdByItem, holdByInward } = holds;
  const qtyByItem = new Map(stocks.map((s) => [String(s.item), Number(s.currentQty) || 0]));
  const todayStr = new Date().toISOString().slice(0, 10);
  const shortages = [];

  for (const ing of scaledIngredients) {
    if (ing.usedQty <= 0) continue;
    const itemIdStr = String(ing.item);
    const totalStock = qtyByItem.get(itemIdStr) || 0;
    const onHold = holdByItem.get(itemIdStr) || 0;
    const available = Number(Math.max(0, totalStock - onHold).toFixed(4));
    if (available + 0.0001 < ing.usedQty) {
      const holdNote = onHold > 0 ? ` (${totalStock} in stock − ${onHold} on transfer hold)` : '';
      shortages.push(`${ing.itemName} (need ${ing.usedQty} ${ing.baseUom}, available ${available} ${ing.baseUom}${holdNote})`);
      continue;
    }

    if (ing.itemType === 'Feed Medicine') {
      const validBatches = await FeedStockInward.find({
        farm: farmId,
        item: ing.item,
        status: 'ACTIVE',
        itemType: 'Feed Medicine',
        baseQty: { $gt: 0 },
        expiryDate: { $gte: todayStr },
      })
        .select('baseQty')
        .lean();
      const nonExpiredTotal = validBatches.reduce(
        (sum, b) => sum + Math.max(0, (Number(b.baseQty) || 0) - (holdByInward.get(String(b._id)) || 0)),
        0
      );
      if (nonExpiredTotal + 0.0001 < ing.usedQty) {
        shortages.push(
          `${ing.itemName} non-expired batch stock insufficient (need ${ing.usedQty} ${ing.baseUom}, valid available ${Number(nonExpiredTotal.toFixed(3))} ${ing.baseUom})`
        );
      }
    }
  }

  if (shortages.length > 0) {
    throw createHttpError(`Insufficient stock: ${shortages.join('; ')}`, 400);
  }
}

/**
 * Validates all optional General Medicine add-ons have enough non-expired stock in MedicineBatch.
 */
export async function verifyGeneralMedicinesAvailable(farmId, extraGeneralMedicines = []) {
  if (!Array.isArray(extraGeneralMedicines) || extraGeneralMedicines.length === 0) return [];

  const todayStr = new Date().toISOString().slice(0, 10);
  const normalized = [];

  for (const row of extraGeneralMedicines) {
    const medId = row.medicineId || row.medicine;
    const qty = Number(row.quantity);
    if (!medId || !mongoose.Types.ObjectId.isValid(medId)) {
      throw createHttpError('Valid General Medicine ID is required.', 400);
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      throw createHttpError('Extra General Medicine quantity must be greater than 0.', 400);
    }

    const med = await MedicineMaster.findById(medId).select('name unit active').lean();
    if (!med || med.active === false) {
      throw createHttpError('Selected General Medicine is inactive or not found.', 404);
    }

    const batches = await MedicineBatch.find({
      medicine: med._id,
      farm: farmId,
      status: 'AVAILABLE',
      quantityAvailable: { $gt: 0 },
      expiryDate: { $gte: todayStr },
    })
      .select('quantityAvailable')
      .lean();

    const avail = batches.reduce((sum, b) => sum + (Number(b.quantityAvailable) || 0), 0);
    if (avail + 0.0001 < qty) {
      throw createHttpError(
        `Insufficient non-expired General Medicine stock for "${med.name}" (need ${qty} ${med.unit}, available ${avail} ${med.unit}).`,
        400
      );
    }

    normalized.push({ medicine: med, quantity: qty });
  }

  return normalized;
}

/**
 * Deducts `neededQty` of a Feed Medicine across active non-expired FeedStockInward batches (FEFO).
 */
export async function deductFeedMedBatchesFEFO({ farmId, itemId, itemName, neededQty }) {
  const todayStr = new Date().toISOString().slice(0, 10);

  const [batches, holds] = await Promise.all([
    FeedStockInward.find({
      farm: farmId,
      item: itemId,
      status: 'ACTIVE',
      itemType: 'Feed Medicine',
      baseQty: { $gt: 0 },
      expiryDate: { $gte: todayStr },
    }).sort({ expiryDate: 1, inwardDate: 1 }),
    getPendingTransferHolds(farmId),
  ]);

  const { holdByInward } = holds;
  let remaining = Number(neededQty) || 0;
  const allocations = [];

  for (const batch of batches) {
    if (remaining <= 0.0001) break;
    const rawAvail = Number(batch.baseQty) || 0;
    const held = holdByInward.get(String(batch._id)) || 0;
    const avail = Math.max(0, Number((rawAvail - held).toFixed(4)));
    if (avail <= 0.0001) continue;
    const take = Math.min(avail, remaining);

    batch.baseQty = Number((rawAvail - take).toFixed(4));
    await batch.save();

    allocations.push({
      inwardId: batch._id,
      batchNumber: batch.batchNumber || '',    
      expiryDate: batch.expiryDate || '',
      deductedQty: Number(take.toFixed(4)),
    });

    remaining = Number((remaining - take).toFixed(4));
  }

  if (remaining > 0.0001) {
    throw createHttpError(
      `Non-expired batch stock insufficient for ${itemName} (short by ${remaining}).`,
      400
    );
  }

  return allocations;
}

/**
 * Deducts optional General Medicine from General Medicine Module (FEFO)
 * and logs MedicineIssue (destinationType: 'FEED_MILL') + MedicineTransaction.
 */
export async function issueExtraGeneralMedicinesFEFO({
  farmId,
  feedMillBatchNumber,
  formulationName,
  verifiedExtras = [],
  preparedBy,
  userId,
}) {
  if (!verifiedExtras.length) return [];

  const todayStr = new Date().toISOString().slice(0, 10);
  const snapshots = [];

  for (const { medicine, quantity } of verifiedExtras) {
    const batches = await MedicineBatch.find({
      medicine: medicine._id,
      farm: farmId,
      status: 'AVAILABLE',
      quantityAvailable: { $gt: 0 },
      expiryDate: { $gte: todayStr },
    }).sort({ expiryDate: 1 });

    let remaining = quantity;

    for (const b of batches) {
      if (remaining <= 0.0001) break;
      const take = Math.min(Number(b.quantityAvailable) || 0, remaining);
      if (take <= 0) continue;

      const updatedBatch = await MedicineBatch.findOneAndUpdate(
        {
          _id: b._id,
          quantityAvailable: { $gte: take },
          status: 'AVAILABLE',
          expiryDate: { $gte: todayStr },
        },
        { $inc: { quantityAvailable: -take } },
        { new: true }
      );

      if (!updatedBatch) {
        throw createHttpError(
          `Concurrent stock change for General Medicine "${medicine.name}" (Batch ${b.batchNumber}). Please retry.`,
          400
        );
      }

      if (updatedBatch.quantityAvailable <= 0) {
        updatedBatch.quantityAvailable = 0;
        updatedBatch.status = 'DEPLETED';
        await updatedBatch.save();
      }

      const issueNumber = await getNextGeneralMedIssueNumber();
      const newIssue = await MedicineIssue.create({
        issueNumber,
        issueDate: todayStr,
        medicine: medicine._id,
        batch: updatedBatch._id,
        batchNumber: updatedBatch.batchNumber,
        farm: farmId,
        destinationType: 'FEED_MILL',
        feedMillBatchNumber,
        feedType: 'OTHER',
        shed: 'Feed Mill',
        issuedQuantity: take,
        unit: medicine.unit,
        purpose: 'FEED_ADDITIVE',
        issuedTo: preparedBy || 'FeedMill Operator',
        issuedBy: userId,
        remarks: `Added during Feed Production ${feedMillBatchNumber} (${formulationName})`,
      });

      await MedicineTransaction.create({
        transactionType: 'ISSUE_OUTWARD',
        medicine: medicine._id,
        batch: updatedBatch._id,
        batchNumber: updatedBatch.batchNumber,
        farm: farmId,
        quantity: take,
        unit: medicine.unit,
        balanceAfter: updatedBatch.quantityAvailable,
        referenceModel: 'MedicineIssue',
        referenceId: newIssue._id,
        performedBy: userId,
        remarks: `Issued to Feed Mill (Batch: ${feedMillBatchNumber}, Feed: ${formulationName})`,
      });

      snapshots.push({
        medicine: medicine._id,
        medicineName: medicine.name,
        quantity: Number(take.toFixed(4)),
        unit: medicine.unit,
        batchNumber: updatedBatch.batchNumber,
        medicineIssueId: newIssue._id,
      });

      remaining = Number((remaining - take).toFixed(4));
    }

    if (remaining > 0.0001) {
      throw createHttpError(
        `Insufficient non-expired General Medicine stock for "${medicine.name}".`,
        400
      );
    }
  }

  return snapshots;
}

/**
 * Reverses optional General Medicine deductions if an Admin cancels a Feed Production batch.
 */
export async function reverseExtraGeneralMedicines({ batch, userId }) {
  for (const extra of batch.extraGeneralMedicines || []) {
    if (!extra.medicineIssueId) continue;
    const issue = await MedicineIssue.findById(extra.medicineIssueId);
    if (!issue) continue;

    const restoredBatch = await MedicineBatch.findByIdAndUpdate(
      issue.batch,
      {
        $inc: { quantityAvailable: extra.quantity },
        $set: { status: 'AVAILABLE' },
      },
      { new: true }
    );

    if (restoredBatch) {
      await MedicineTransaction.create({
        transactionType: 'RETURN_INWARD',
        medicine: issue.medicine,
        batch: restoredBatch._id,
        batchNumber: restoredBatch.batchNumber,
        farm: batch.farm,
        quantity: extra.quantity,
        unit: extra.unit || restoredBatch.unit || 'unit',
        balanceAfter: restoredBatch.quantityAvailable,
        referenceModel: 'MedicineIssue',
        referenceId: issue._id,
        performedBy: userId,
        remarks: `Returned from cancelled Feed Production ${batch.batchNumber}`,
      });
    }
  }
}


