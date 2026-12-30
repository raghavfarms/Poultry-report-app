import mongoose from 'mongoose';
import FeedProductionBatch from '../models/FeedProductionBatch.js';
import FeedFormulation from '../models/FeedFormulation.js';
import FeedMedRawMaster from '../models/FeedMedRawMaster.js';
import FarmStock from '../models/FarmStock.js';
import FeedStockInward from '../models/FeedStockInward.js';
import DailyFlockShedEntry from '../models/DailyFlockShedEntry.js';
import Firm from '../../models/Firm.js';
import { canAccessFirm } from '../../middleware/auth.js';
import { getPermittedFirmsForModule } from '../../utils/userFirms.js';
import {
  getNextProductionBatchNumber,
  calculateScaledIngredients,
  verifyIngredientsStockAvailable,
  verifyGeneralMedicinesAvailable,
  deductFeedMedBatchesFEFO,
  issueExtraGeneralMedicinesFEFO,
  reverseExtraGeneralMedicines,
} from '../services/feedProductionService.js';
import { ensureBatchesInitialized } from '../services/feedBatchFifoService.js';
import { validateEntryDateWindow } from '../services/dateWindowService.js';

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function resolveFarmId(farmInput) {
  if (!farmInput) return null;
  if (mongoose.Types.ObjectId.isValid(farmInput)) {
    const exists = await Firm.exists({ _id: farmInput });
    if (exists) return farmInput;
  }
  const key = String(farmInput).trim();
  if (!key) return null;
  const firm = await Firm.findOne({ name: new RegExp(escapeRegex(key), 'i') })
    .select('_id')
    .lean();
  return firm?._id || null;
}

async function resolveFormulationItemsForFarm(farmId, formulation) {
  const normKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const activeMaster = await FeedMedRawMaster.find({ isActive: true })
    .select('_id name aliasName itemType uom')
    .lean();
  const activeById = new Map(activeMaster.map((m) => [String(m._id), m]));

  const farmStocks = await FarmStock.find({ farm: farmId, item: { $ne: null } })
    .select('item currentQty')
    .lean();
  const qtyByItemId = new Map(farmStocks.map((s) => [String(s.item), Number(s.currentQty) || 0]));

  let repairedInDb = false;
  const resolvedItems = (formulation.items || []).map((it) => {
    const idStr = String(it.itemId);
    const hasExactActive = activeById.has(idStr);
    const exactQty = qtyByItemId.get(idStr) || 0;

    if (hasExactActive && exactQty > 0) return it;

    const targetNameKey = normKey(it.itemName);
    const candidates = activeMaster.filter(
      (m) => normKey(m.name) === targetNameKey || (m.aliasName && normKey(m.aliasName) === targetNameKey)
    );
    const best =
      candidates.find((c) => (qtyByItemId.get(String(c._id)) || 0) > 0) ||
      (!hasExactActive ? candidates[0] : null);

    if (best && String(best._id) !== idStr) {
      if (!hasExactActive) repairedInDb = true;
      return {
        ...it,
        itemId: best._id,
        itemType: best.itemType,
        itemName: best.name,
        uom: best.uom || it.uom || 'kg',
      };
    }
    return it;
  });

  if (repairedInDb) {
    await FeedFormulation.findByIdAndUpdate(formulation._id, { $set: { items: resolvedItems } });
  }

  return { ...formulation, items: resolvedItems };
}

// 1. CREATE Feed Production Batch (BOM Scaling -> Deduct FarmStock & FEFO Med -> Add FINISHED_FEED)
// POST /api/feed-med-raw/production
export async function createProductionBatch(req, res) {
  try {
    const {
      farm,
      formulationId,
      batchTons,
      lossKg = 0,
      extraGeneralMedicines = [],
      preparedBy = '',
      notes = '',
      productionDate,
    } = req.body;

    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    if (!canAccessFirm(req.user, farmId, 'feed-med-raw')) {
      return res.status(403).json({ success: false, message: 'You do not have access to this farm.' });
    }
    if (!formulationId || !mongoose.Types.ObjectId.isValid(formulationId)) {
      return res.status(400).json({ success: false, message: 'Valid Feed Formulation recipe is required.' });
    }

    const dateCheck = validateEntryDateWindow(productionDate, req.user?.role, 'Production Date');
    if (dateCheck.error) {
      return res.status(dateCheck.status).json({ success: false, message: dateCheck.error });
    }

    const rawFormulation = await FeedFormulation.findById(formulationId).lean();
    if (!rawFormulation || rawFormulation.isActive === false) {
      return res.status(404).json({ success: false, message: 'Active Feed Formulation recipe not found.' });
    }
    const formulation = await resolveFormulationItemsForFarm(farmId, rawFormulation);

    // 1. Validate minimum 0.5 Ton batch size & scale ingredients first to get real mixed weight
    const tons = Number(batchTons);
    if (!Number.isFinite(tons) || tons < 0.5) {
      return res.status(400).json({
        success: false,
        message: 'Batch size must be at least 0.5 Ton.',
      });
    }

    const scaledIngredients = calculateScaledIngredients(formulation, tons);
    const scaledSumKg = Number(
      scaledIngredients.reduce((sum, ing) => sum + (Number(ing.usedQty) || 0), 0).toFixed(3)
    );
    const grossProducedKg = scaledSumKg > 0 ? scaledSumKg : Number((tons * 1000).toFixed(3));

    const lossNum = lossKg === '' || lossKg === null || lossKg === undefined ? 0 : Number(lossKg);
    if (!Number.isFinite(lossNum) || lossNum < 0) {
      return res.status(400).json({
        success: false,
        message: 'Loss (kg) cannot be negative.',
      });
    }
    if (lossNum >= grossProducedKg) {
      return res.status(400).json({
        success: false,
        message: `Loss (${lossNum} kg) must be less than total mixed feed (${grossProducedKg} kg).`,
      });
    }
    const totalProducedKg = Number((grossProducedKg - lossNum).toFixed(3));

    // 2. Verify ALL stock (FarmStock + non-expired FEFO + extra General Medicines) BEFORE deducting
    await verifyIngredientsStockAvailable(farmId, scaledIngredients);
    const verifiedExtras = await verifyGeneralMedicinesAvailable(farmId, extraGeneralMedicines);

    // 3. Generate sequential batch number (FPB-XXXX)
    const batchNumber = await getNextProductionBatchNumber();

    // 4. Deduct each recipe ingredient atomically from FarmStock (+ FEFO batches for Feed Medicine)
    const completedDeductions = [];
    for (const ing of scaledIngredients) {
      if (ing.usedQty <= 0) continue;

      if (ing.itemType === 'Feed Medicine') {
        ing.batchAllocations = await deductFeedMedBatchesFEFO({
          farmId,
          itemId: ing.item,
          itemName: ing.itemName,
          neededQty: ing.usedQty,
        });
      }

      const deducted = await FarmStock.findOneAndUpdate(
        { farm: farmId, item: ing.item, currentQty: { $gte: ing.usedQty } },
        {
          $inc: { currentQty: -ing.usedQty },
          $set: { lastUpdatedBy: req.user._id },
        },
        { new: true }
      );

      if (!deducted) {
        // Roll back this item's FEFO batch deductions and all prior deducted ingredients
        for (const alloc of ing.batchAllocations || []) {
          await FeedStockInward.findByIdAndUpdate(alloc.inwardId, {
            $inc: { baseQty: alloc.deductedQty },
          });
        }
        for (const prev of completedDeductions) {
          await FarmStock.findOneAndUpdate(
            { farm: farmId, item: prev.item },
            { $inc: { currentQty: prev.usedQty }, $set: { lastUpdatedBy: req.user._id } }
          );
          for (const alloc of prev.batchAllocations || []) {
            await FeedStockInward.findByIdAndUpdate(alloc.inwardId, {
              $inc: { baseQty: alloc.deductedQty },
            });
          }
        }
        return res.status(400).json({
          success: false,
          message: `Insufficient stock for ${ing.itemName} while deducting.`,
        });
      }

      completedDeductions.push(ing);
    }

    // 5. Deduct optional General Medicines from General Medicine module (FEFO -> FEED_MILL issue)
    const operatorName = String(preparedBy || req.user?.name || 'FeedMill Operator').trim();
    const extraSnapshots = await issueExtraGeneralMedicinesFEFO({
      farmId,
      feedMillBatchNumber: batchNumber,
      formulationName: formulation.feedName,
      verifiedExtras,
      preparedBy: operatorName,
      userId: req.user._id,
    });

    // 6. Add Prepared Feed (FINISHED_FEED) to FarmStock
    const finishedStock = await FarmStock.findOneAndUpdate(
      { farm: farmId, formulation: formulation._id },
      {
        $setOnInsert: {
          farm: farmId,
          stockCategory: 'FINISHED_FEED',
          item: null,
          formulation: formulation._id,
          baseUom: 'kg',
        },
        $set: { lastUpdatedBy: req.user._id },
        $inc: { currentQty: totalProducedKg },
      },
      { upsert: true, new: true }
    ).lean();

    // 7. Save immutable FeedProductionBatch record
    const createdBatch = await FeedProductionBatch.create({
      batchNumber,
      productionDate: dateCheck.date,
      farm: farmId,
      formulation: formulation._id,
      batchTons: tons,
      grossProducedKg,
      lossKg: Number(lossNum.toFixed(3)),
      totalProducedKg,
      remainingQtyKg: totalProducedKg,
      ingredientsUsed: scaledIngredients,
      extraGeneralMedicines: extraSnapshots,
      preparedBy: operatorName,
      notes: String(notes || '').trim(),
      status: 'COMPLETED',
      createdBy: req.user._id,
    });

    const populatedBatch = await FeedProductionBatch.findById(createdBatch._id)
      .populate('farm', 'name code')
      .populate('formulation', 'bomNumber feedName feedType targetBatchSize')
      .populate('createdBy', 'name email')
      .lean();

    return res.status(201).json({
      success: true,
      message: `Feed batch ${batchNumber} produced (+${totalProducedKg} kg ${formulation.feedName}${lossNum > 0 ? `, Loss: ${lossNum} kg` : ''}).`,
      batch: populatedBatch,
      finishedStock,
    });
  } catch (err) {
    console.error('Error creating feed production batch:', err);
    return res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Internal server error',
    });
  }
}

// 2. GET Feed Production History
// GET /api/feed-med-raw/production
export async function getProductionBatches(req, res) {
  try {
    const { farm, status, fromDate, toDate, search } = req.query;
    const filter = {};

    if (farm && mongoose.Types.ObjectId.isValid(farm)) {
      if (!canAccessFirm(req.user, farm, 'feed-med-raw')) {
        return res.status(403).json({ success: false, message: 'You do not have access to this farm.' });
      }
      filter.farm = farm;
    } else {
      const permitted = getPermittedFirmsForModule(req.user, 'feed-med-raw');
      if (permitted !== null) {
        filter.farm = { $in: permitted };
      }
    }
    if (status && ['COMPLETED', 'CANCELLED'].includes(status)) {
      filter.status = status;
    }
    if (fromDate || toDate) {
      filter.productionDate = {};
      if (fromDate) filter.productionDate.$gte = new Date(fromDate);
      if (toDate) {
        const end = new Date(toDate);
        end.setHours(23, 59, 59, 999);
        filter.productionDate.$lte = end;
      }
    }
    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      filter.batchNumber = { $regex: q, $options: 'i' };
    }

    if (filter.farm && typeof filter.farm === 'string') {
      await ensureBatchesInitialized(filter.farm);
    }

    const batches = await FeedProductionBatch.find(filter)
      .populate('farm', 'name code')
      .populate('formulation', 'bomNumber feedName feedType targetBatchSize')
      .populate('createdBy', 'name email')
      .sort({ productionDate: -1, createdAt: -1 })
      .lean();

    return res.json({ success: true, count: batches.length, batches });
  } catch (err) {
    console.error('Error fetching feed production batches:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 3. CANCEL Feed Production Batch (Admin reversal)
// PATCH /api/feed-med-raw/production/:id/cancel
export async function cancelProductionBatch(req, res) {
  try {
    const batch = await FeedProductionBatch.findById(req.params.id);
    if (!batch) {
      return res.status(404).json({ success: false, message: 'Production batch not found.' });
    }
    if (batch.status === 'CANCELLED') {
      return res.status(400).json({ success: false, message: 'This production batch is already cancelled.' });
    }

    // Verify against actual DailyFlockShedEntry allocations whether this batch really fed any sheds
    const shedDocs = await DailyFlockShedEntry.find({
      status: { $ne: 'CANCELLED' },
      $or: [
        { 'shedEntries.feedBatchAllocations.productionBatch': batch._id },
        { 'shedEntries.maleFeedBatchAllocations.productionBatch': batch._id },
      ],
    })
      .select('shedEntries.feedBatchAllocations shedEntries.maleFeedBatchAllocations')
      .lean();

    let fedToShedsKg = 0;
    for (const doc of shedDocs) {
      for (const line of doc.shedEntries || []) {
        for (const alloc of line.feedBatchAllocations || []) {
          if (String(alloc.productionBatch) === String(batch._id)) {
            fedToShedsKg += Number(alloc.deductedQtyKg) || 0;
          }
        }
        for (const alloc of line.maleFeedBatchAllocations || []) {
          if (String(alloc.productionBatch) === String(batch._id)) {
            fedToShedsKg += Number(alloc.deductedQtyKg) || 0;
          }
        }
      }
    }

    if (fedToShedsKg > 0.0001) {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel ${batch.batchNumber}: ${Number(fedToShedsKg.toFixed(2))} kg was already fed to sheds (cancel/edit that Daily Shed entry first).`,
      });
    }

    // Safely deduct any remaining finished-feed stock (does not block if FarmStock was manually adjusted earlier)
    const finishedStock = await FarmStock.findOne({
      farm: batch.farm,
      formulation: batch.formulation,
    });

    const deductAmount =
      batch.remainingQtyKg !== undefined && batch.remainingQtyKg !== null
        ? Math.max(0, Number(batch.remainingQtyKg) || 0)
        : Math.max(0, Number(batch.totalProducedKg) || 0);

    if (finishedStock) {
      const safeDeduct = Math.min(Number(finishedStock.currentQty) || 0, deductAmount);
      finishedStock.currentQty = Number(Math.max(0, (Number(finishedStock.currentQty) || 0) - safeDeduct).toFixed(4));
      finishedStock.lastUpdatedBy = req.user._id;
      await finishedStock.save();
    }

    for (const ing of batch.ingredientsUsed || []) {
      if (ing.usedQty <= 0) continue;

      await FarmStock.findOneAndUpdate(
        { farm: batch.farm, item: ing.item },
        {
          $inc: { currentQty: ing.usedQty },
          $set: { lastUpdatedBy: req.user._id },
        }
      );

      for (const alloc of ing.batchAllocations || []) {
        if (!alloc.inwardId || !alloc.deductedQty) continue;
        await FeedStockInward.findByIdAndUpdate(alloc.inwardId, {
          $inc: { baseQty: alloc.deductedQty },
        });
      }
    }

    await reverseExtraGeneralMedicines({ batch, userId: req.user._id });

    batch.status = 'CANCELLED';
    batch.remainingQtyKg = 0;
    await batch.save();

    return res.json({
      success: true,
      message: `Production batch ${batch.batchNumber} cancelled and ingredients restored.`,
      batch,
    });
  } catch (err) {
    console.error('Error cancelling feed production batch:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}
