import mongoose from 'mongoose';
import FeedStockInward from '../models/FeedStockInward.js';
import FarmStock from '../models/FarmStock.js';
import FeedMedRawMaster from '../models/FeedMedRawMaster.js';
import FeedFormulation from '../models/FeedFormulation.js';
import FeedSupplier from '../models/FeedSupplier.js';
import Firm from '../../models/Firm.js';
import { canAccessFirm } from '../../middleware/auth.js';
import { getPermittedFirmsForModule } from '../../utils/userFirms.js';
import { toBaseQuantity, getNextInwardNumber, getNextInwardNumberStart } from '../services/stockUnitService.js';
import { ensureBatchesInitialized, syncBatchesToFarmQty } from '../services/feedBatchFifoService.js';
import { validateEntryDateWindow } from '../services/dateWindowService.js';
import { reverseExtraGeneralMedicines } from '../services/feedProductionService.js';
import { getPendingTransferHolds } from '../services/transferHoldService.js';
import FeedProductionBatch from '../models/FeedProductionBatch.js';
import DailyFlockShedEntry from '../models/DailyFlockShedEntry.js';
import FeedStockAudit from '../models/FeedStockAudit.js';
import FeedStockTransfer from '../models/FeedStockTransfer.js';
import Flock from '../models/Flock.js';
import { recomputeFlockTotals } from './flockController.js';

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

// 1. CREATE Stock Inward (Gate Entry -> Atomic FarmStock +)
// POST /api/feed-med-raw/inward
export async function createStockInward(req, res) {
  try {
    const {
      inwardDate,
      farm,
      item,
      supplier,
      quantity,
      uom,
      batchNumber = '',
      expiryDate = '',
      receiverName = '',
    } = req.body;

    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    if (!canAccessFirm(req.user, farmId, 'feed-med-raw')) {
      return res.status(403).json({ success: false, message: 'You do not have access to this farm.' });
    }

    if (!item || !mongoose.Types.ObjectId.isValid(item)) {
      return res.status(400).json({ success: false, message: 'Valid Item is required.' });
    }

    const qtyNum = Number(quantity);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      return res.status(400).json({ success: false, message: 'Quantity must be greater than 0.' });
    }

    const masterItem = await FeedMedRawMaster.findById(item).lean();
    if (!masterItem || masterItem.isActive === false) {
      return res.status(404).json({ success: false, message: 'Active master item not found.' });
    }

    if (masterItem.itemType === 'Feed Medicine') {
      if (!String(batchNumber || '').trim()) {
        return res.status(400).json({
          success: false,
          message: 'Batch No is required for Feed Medicine.',
        });
      }
      if (!String(expiryDate || '').trim()) {
        return res.status(400).json({
          success: false,
          message: 'Expiry Date is required for Feed Medicine.',
        });
      }
    }

    let supplierId = null;
    if (supplier) {
      if (!mongoose.Types.ObjectId.isValid(supplier)) {
        return res.status(400).json({ success: false, message: 'Invalid Supplier ID.' });
      }
      const supExists = await FeedSupplier.exists({ _id: supplier, active: true });
      if (!supExists) {
        return res.status(404).json({ success: false, message: 'Active supplier not found.' });
      }
      supplierId = supplier;
    }

    const entryUom = (uom || masterItem.uom || 'kg').toLowerCase().trim();
    const { baseQty, baseUom } = toBaseQuantity(qtyNum, entryUom);
    const { baseUom: masterBaseUom } = toBaseQuantity(1, masterItem.uom);

    if (baseUom !== masterBaseUom) {
      return res.status(400).json({
        success: false,
        message: `Unit mismatch: "${masterItem.name}" is tracked in ${masterBaseUom}, cannot inward in ${entryUom}.`,
      });
    }

    const stockCategory =
      masterItem.itemType === 'Feed Medicine' ? 'FEED_MEDICINE' : 'RAW_MATERIAL';

    const dateCheck = validateEntryDateWindow(inwardDate, req.user?.role, 'Stock In Date');
    if (dateCheck.error) {
      return res.status(dateCheck.status).json({ success: false, message: dateCheck.error });
    }

    const inwardNumber = await getNextInwardNumber();

    const inward = await FeedStockInward.create({
      inwardNumber,
      inwardDate: dateCheck.date,
      farm: farmId,
      item: masterItem._id,
      itemType: masterItem.itemType,
      supplier: supplierId,
      quantity: qtyNum,
      uom: entryUom,
      baseQty,
      baseUom,
      batchNumber: masterItem.itemType === 'Feed Medicine' ? String(batchNumber).trim() : '',
      expiryDate: masterItem.itemType === 'Feed Medicine' ? String(expiryDate).trim() : '',
      receiverName: String(receiverName || req.user?.name || '').trim(),
      status: 'ACTIVE',
      createdBy: req.user._id,
    });

    const updatedStock = await FarmStock.findOneAndUpdate(
      { farm: farmId, item: masterItem._id },
      {
        $setOnInsert: {
          farm: farmId,
          stockCategory,
          item: masterItem._id,
          formulation: null,
          baseUom,
        },
        $set: { lastUpdatedBy: req.user._id },
        $inc: { currentQty: baseQty },
      },
      { upsert: true, new: true }
    ).lean();

    const populatedInward = await FeedStockInward.findById(inward._id)
      .populate('farm', 'name code')
      .populate('item', 'code name itemType uom')
      .populate('supplier', 'code name')
      .populate('createdBy', 'name email')
      .lean();

    return res.status(201).json({
      success: true,
      message: `Inward ${inwardNumber} recorded (+${baseQty} ${baseUom}).`,
      inward: populatedInward,
      stock: updatedStock,
    });
  } catch (err) {
    console.error('Error creating stock inward:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 2. GET Stock Inward History
// GET /api/feed-med-raw/inward
export async function getStockInwards(req, res) {
  try {
    const { farm, itemType, status, fromDate, toDate, search } = req.query;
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
    if (itemType && itemType !== 'All') {
      filter.itemType = itemType;
    }
    if (status && ['ACTIVE', 'CANCELLED'].includes(status)) {
      filter.status = status;
    }
    if (fromDate || toDate) {
      filter.inwardDate = {};
      if (fromDate) filter.inwardDate.$gte = new Date(fromDate);
      if (toDate) {
        const end = new Date(toDate);
        end.setHours(23, 59, 59, 999);
        filter.inwardDate.$lte = end;
      }
    }
    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      filter.$or = [
        { inwardNumber: { $regex: q, $options: 'i' } },
        { batchNumber: { $regex: q, $options: 'i' } },
      ];
    }

    const inwards = await FeedStockInward.find(filter)
      .populate('farm', 'name code')
      .populate('item', 'code name itemType uom')
      .populate('supplier', 'code name')
      .populate('createdBy', 'name email')
      .sort({ inwardDate: -1, createdAt: -1 })
      .lean();

    return res.json({ success: true, count: inwards.length, inwards });
  } catch (err) {
    console.error('Error fetching stock inwards:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 3. CANCEL / CLEAR Stock Inward (Fully cancels unconsumed inwards; clears unused remainder on partially-consumed Med batches)
// PATCH /api/feed-med-raw/inward/:id/cancel
export async function cancelStockInward(req, res) {
  try {
    const inward = await FeedStockInward.findById(req.params.id);
    if (!inward) {
      return res.status(404).json({ success: false, message: 'Stock inward entry not found.' });
    }
    if (inward.status === 'CANCELLED') {
      return res.status(400).json({ success: false, message: 'This inward entry is already cancelled.' });
    }

    const { baseQty: originalBaseQty } = toBaseQuantity(inward.quantity, inward.uom || inward.baseUom);
    const unusedQty = Number(inward.baseQty) || 0;
    const { holdByItem, holdByInward } = await getPendingTransferHolds(inward.farm);

    if (inward.itemType === 'Feed Medicine') {
      const heldForBatch = holdByInward.get(String(inward._id)) || 0;
      if (heldForBatch > 0) {
        return res.status(400).json({
          success: false,
          message: `Cannot cancel/delete batch #${inward.batchNumber || inward.inwardNumber}: ${heldForBatch} ${inward.baseUom} is currently on hold for a pending transfer.`,
        });
      }
      const hasFeedMillConsumption = unusedQty + 0.0001 < originalBaseQty;
      inward.baseQty = 0;
      if (!hasFeedMillConsumption) {
        inward.status = 'CANCELLED';
      }
      await inward.save();

      // Re-sync FarmStock.currentQty strictly to remaining active batches so there is never drift
      const remainingMedInwards = await FeedStockInward.find({
        farm: inward.farm,
        item: inward.item,
        status: 'ACTIVE',
        itemType: 'Feed Medicine',
        baseQty: { $gt: 0 },
      })
        .select('baseQty')
        .lean();

      const syncedQty = Number(
        remainingMedInwards.reduce((sum, doc) => sum + (Number(doc.baseQty) || 0), 0).toFixed(4)
      );

      const updatedStock = await FarmStock.findOneAndUpdate(
        { farm: inward.farm, item: inward.item },
        {
          $set: {
            currentQty: syncedQty,
            lastUpdatedBy: req.user._id,
          },
        },
        { new: true }
      );

      return res.json({
        success: true,
        message: hasFeedMillConsumption
          ? `Removed unused batch stock (-${unusedQty} ${inward.baseUom}) for #${inward.batchNumber || inward.inwardNumber}. FeedMill history kept intact.`
          : `Inward ${inward.inwardNumber} cancelled and batch stock reversed.`,
        inward,
        stock: updatedStock,
      });
    }

    // Raw Material: Atomically deduct ONLY if sufficient free stock (excluding pending transfer holds) remains
    const heldForItem = holdByItem.get(String(inward.item)) || 0;
    const requiredTotal = Number((unusedQty + heldForItem).toFixed(4));
    const decremented = await FarmStock.findOneAndUpdate(
      {
        farm: inward.farm,
        item: inward.item,
        currentQty: { $gte: requiredTotal },
      },
      {
        $inc: { currentQty: -unusedQty },
        $set: { lastUpdatedBy: req.user._id },
      },
      { new: true }
    );

    if (!decremented) {
      return res.status(400).json({
        success: false,
        message:
          heldForItem > 0
            ? `Cannot cancel: ${heldForItem} ${inward.baseUom} is on hold for a pending transfer or already consumed in FeedMill.`
            : 'Cannot cancel: part of this inward stock has already been consumed in FeedMill.',
      });
    }

    inward.status = 'CANCELLED';
    inward.baseQty = 0;
    await inward.save();

    return res.json({
      success: true,
      message: `Inward ${inward.inwardNumber} cancelled and stock reversed.`,
      inward,
      stock: decremented,
    });
  } catch (err) {
    console.error('Error cancelling stock inward:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 4. GET Live Farm Stock (Raw Material, Feed Medicine, Finished Feed + FEFO Batches)
// GET /api/feed-med-raw/inward/stock
export async function getFarmStocks(req, res) {
  try {
    const { farm, stockCategory } = req.query;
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
    if (stockCategory && stockCategory !== 'All') {
      filter.stockCategory = stockCategory;
    }

    const stocks = await FarmStock.find(filter)
      .populate('farm', 'name code')
      .populate('item', 'code name itemType uom reorderLevel packagingType packSize')
      .populate('formulation', 'bomNumber feedName feedType consumedBy flockName targetBatchSize')
      .sort({ updatedAt: -1 })
      .lean();

    // Attach active non-empty batch & expiry details for Feed Medicine rows (FEFO ordered)
    const medInwardFilter = {
      status: 'ACTIVE',
      itemType: 'Feed Medicine',
      baseQty: { $gt: 0 },
      ...(filter.farm ? { farm: filter.farm } : {}),
    };
    const medInwards = await FeedStockInward.find(medInwardFilter)
      .sort({ expiryDate: 1, inwardDate: 1 })
      .select('farm item batchNumber expiryDate baseQty baseUom inwardDate')
      .lean();

    const batchesByKey = new Map();
    for (const inw of medInwards) {
      const key = `${String(inw.farm)}:${String(inw.item)}`;
      if (!batchesByKey.has(key)) batchesByKey.set(key, []);
      const list = batchesByKey.get(key);
      const batchNo = (inw.batchNumber || '').trim() || 'NO-BATCH';
      const exp = (inw.expiryDate || '').trim();
      const existing = list.find((b) => b.batchNumber === batchNo && b.expiryDate === exp);
      if (existing) {
        existing.qty = Number((existing.qty + (Number(inw.baseQty) || 0)).toFixed(3));
        existing.inwardIds.push(inw._id);
      } else {
        list.push({
          inwardId: inw._id,
          inwardIds: [inw._id],
          batchNumber: batchNo,
          expiryDate: exp,
          qty: Number(inw.baseQty) || 0,
          uom: inw.baseUom || 'kg',
        });
      }
    }

    // Attach active live (> 0 kg) prepared feed batches for FINISHED_FEED rows (FIFO ordered)
    const finishedFarmIds = Array.from(
      new Set(
        stocks
          .filter((s) => s.stockCategory === 'FINISHED_FEED')
          .map((s) => String(s.farm?._id || s.farm))
      )
    );
    for (const fId of finishedFarmIds) {
      await ensureBatchesInitialized(fId);
    }

    const finishedBatchesByKey = new Map();
    if (finishedFarmIds.length > 0) {
      const liveProdBatches = await FeedProductionBatch.find({
        farm: { $in: finishedFarmIds },
        status: 'COMPLETED',
        remainingQtyKg: { $gt: 0 },
      })
        .sort({ productionDate: 1, createdAt: 1 })
        .select('farm formulation batchNumber productionDate batchTons totalProducedKg remainingQtyKg preparedBy')
        .lean();

      for (const pb of liveProdBatches) {
        const key = `${String(pb.farm)}:${String(pb.formulation)}`;
        if (!finishedBatchesByKey.has(key)) finishedBatchesByKey.set(key, []);
        finishedBatchesByKey.get(key).push({
          productionBatchId: pb._id,
          batchNumber: pb.batchNumber,
          productionDate: pb.productionDate,
          batchTons: pb.batchTons,
          producedQty: Number(pb.totalProducedKg) || 0,
          qty: Number(pb.remainingQtyKg) || 0,
          uom: 'kg',
          preparedBy: pb.preparedBy || '—',
        });
      }
    }

    const todayMidnight = new Date();
    todayMidnight.setHours(0, 0, 0, 0);

    const getExpiryMeta = (expiryStr) => {
      if (!expiryStr) return { daysLeft: null, status: 'SAFE' };
      const exp = new Date(expiryStr);
      if (Number.isNaN(exp.getTime())) return { daysLeft: null, status: 'SAFE' };
      exp.setHours(0, 0, 0, 0);
      const daysLeft = Math.ceil((exp.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
      if (daysLeft < 0) return { daysLeft, status: 'EXPIRED' };
      if (daysLeft <= 30) return { daysLeft, status: 'SOON' };
      return { daysLeft, status: 'SAFE' };
    };

    const enriched = stocks.map((s) => {
      const farmId = String(s.farm?._id || s.farm);
      const itemId = s.item ? String(s.item._id || s.item) : null;
      const formId = s.formulation ? String(s.formulation._id || s.formulation) : null;
      let rawBatches = [];
      if (s.stockCategory === 'FEED_MEDICINE' && itemId) {
        rawBatches = (batchesByKey.get(`${farmId}:${itemId}`) || []).map((b) => {
          const meta = getExpiryMeta(b.expiryDate);
          return { ...b, daysLeft: meta.daysLeft, status: meta.status };
        });
        rawBatches.sort((a, b) => (a.expiryDate || '9999-99-99').localeCompare(b.expiryDate || '9999-99-99'));
      } else if (s.stockCategory === 'FINISHED_FEED' && formId) {
        rawBatches = finishedBatchesByKey.get(`${farmId}:${formId}`) || [];
      }

      const nextBatch = rawBatches.find((b) => b.expiryDate) || rawBatches[0] || null;
      const nextExpiry = nextBatch?.expiryDate || '';
      const expiryMeta = getExpiryMeta(nextExpiry);
      const reorder = Number(s.item?.reorderLevel) || 0;
      const isLow = s.stockCategory !== 'FINISHED_FEED' && reorder > 0 && s.currentQty <= reorder;

      let shelfStatus = 'SAFE';
      if ((Number(s.currentQty) || 0) <= 0) {
        shelfStatus = 'OUT';
      } else if (s.stockCategory === 'FEED_MEDICINE' && nextExpiry) {
        shelfStatus = expiryMeta.status;
      } else if (isLow) {
        shelfStatus = 'SOON';
      }

      return {
        ...s,
        batches: rawBatches,
        nextExpiry,
        daysLeft: expiryMeta.daysLeft,
        shelfStatus,
      };
    });

    const categoryRank = { FEED_MEDICINE: 0, RAW_MATERIAL: 1, FINISHED_FEED: 2 };
    enriched.sort((a, b) => {
      const rankDiff = (categoryRank[a.stockCategory] ?? 9) - (categoryRank[b.stockCategory] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      const nameA = (a.stockCategory === 'FINISHED_FEED' ? a.formulation?.feedName : a.item?.name) || '';
      const nameB = (b.stockCategory === 'FINISHED_FEED' ? b.formulation?.feedName : b.item?.name) || '';
      return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
    });

    return res.json({ success: true, count: enriched.length, stocks: enriched });
  } catch (err) {
    console.error('Error fetching farm stocks:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 5. UPDATE Farm Stock Details (Name, Quantity, and for Feed Medicine: Batch & Expiry)
// PATCH /api/feed-med-raw/inward/stock/:id
export async function updateFarmStock(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid stock ID.' });
    }

    const stock = await FarmStock.findById(id);
    if (!stock) {
      return res.status(404).json({ success: false, message: 'Farm stock record not found.' });
    }

    const {
      name,
      quantity,
      batchNumber,
      expiryDate,
      oldBatchNumber,
      oldExpiryDate,
    } = req.body;

    const qtyNum = Number(quantity);
    if (!Number.isFinite(qtyNum) || qtyNum < 0) {
      return res.status(400).json({ success: false, message: 'Quantity must be 0 or greater.' });
    }

    // 1. Update Item / Formulation Name if changed
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (name !== undefined && !trimmedName) {
      return res.status(400).json({ success: false, message: 'Item name cannot be empty.' });
    }

    if (trimmedName) {
      if (stock.stockCategory === 'FINISHED_FEED' && stock.formulation) {
        const currentFormulation = await FeedFormulation.findById(stock.formulation).select('feedName').lean();
        if (currentFormulation && currentFormulation.feedName !== trimmedName) {
          await FeedFormulation.findByIdAndUpdate(stock.formulation, { feedName: trimmedName });
        }
      } else if (stock.item) {
        const currentItem = await FeedMedRawMaster.findById(stock.item).select('name itemType').lean();
        if (currentItem && currentItem.name !== trimmedName) {
          const duplicate = await FeedMedRawMaster.findOne({
            _id: { $ne: stock.item },
            itemType: currentItem.itemType,
            name: new RegExp(`^${escapeRegex(trimmedName)}$`, 'i'),
          })
            .select('_id')
            .lean();
          if (duplicate) {
            return res.status(409).json({
              success: false,
              message: `Another ${currentItem.itemType} named "${trimmedName}" already exists.`,
            });
          }
          await FeedMedRawMaster.findByIdAndUpdate(stock.item, { name: trimmedName });
        }
      }
    }

    // 2. Update Quantity + (for Feed Medicine) Batch & Expiry
    const normalizedQty = Number(qtyNum.toFixed(4));

    if (stock.stockCategory === 'FEED_MEDICINE') {
      const cleanBatch = String(batchNumber ?? '').trim();
      const cleanExpiry = String(expiryDate ?? '').trim();

      if (!cleanBatch) {
        return res.status(400).json({ success: false, message: 'Batch No is required for Feed Medicine.' });
      }
      if (!cleanExpiry) {
        return res.status(400).json({ success: false, message: 'Expiry Date is required for Feed Medicine.' });
      }

      const prevBatch = String(oldBatchNumber ?? '').trim();
      const prevExpiry = String(oldExpiryDate ?? '').trim();

      const inwardQuery = {
        farm: stock.farm,
        item: stock.item,
        status: 'ACTIVE',
        itemType: 'Feed Medicine',
      };
      if (prevBatch) {
        inwardQuery.batchNumber = prevBatch === 'NO-BATCH' ? { $in: ['', null] } : prevBatch;
      }
      if (oldExpiryDate !== undefined) {
        inwardQuery.expiryDate = prevExpiry ? prevExpiry : { $in: ['', null] };
      }

      const matchingInwards = await FeedStockInward.find(inwardQuery).sort({ createdAt: -1 });

      if (matchingInwards.length > 0) {
        const oldBatchTotal = matchingInwards.reduce((sum, doc) => sum + (Number(doc.baseQty) || 0), 0);
        const delta = Number((normalizedQty - oldBatchTotal).toFixed(4));

        // Keep batch metadata updated across all inwards in this batch group
        for (const doc of matchingInwards) {
          doc.batchNumber = cleanBatch;
          doc.expiryDate = cleanExpiry;
        }

        // Apply quantity delta cleanly without letting any inward doc go negative
        let remainingDelta = delta;
        if (remainingDelta >= 0) {
          const targetDoc = matchingInwards[0];
          const updatedBase = Number(((Number(targetDoc.baseQty) || 0) + remainingDelta).toFixed(4));
          targetDoc.baseQty = updatedBase;
          targetDoc.uom = stock.baseUom;
          targetDoc.quantity = updatedBase;
        } else {
          let toSubtract = Math.abs(remainingDelta);
          for (const doc of matchingInwards) {
            if (toSubtract <= 0) break;
            const currentBase = Number(doc.baseQty) || 0;
            const take = Math.min(currentBase, toSubtract);
            const updatedBase = Number((currentBase - take).toFixed(4));
            doc.baseQty = updatedBase;
            doc.uom = stock.baseUom;
            doc.quantity = updatedBase;
            toSubtract = Number((toSubtract - take).toFixed(4));
          }
        }

        await Promise.all(matchingInwards.map((doc) => doc.save()));

        // Sync overall FarmStock currentQty by the exact delta (or exact normalizedQty if single batch)
        const totalOtherBatches = await FeedStockInward.countDocuments({
          farm: stock.farm,
          item: stock.item,
          status: 'ACTIVE',
          itemType: 'Feed Medicine',
          _id: { $nin: matchingInwards.map((d) => d._id) },
        });
        stock.currentQty =
          totalOtherBatches === 0
            ? normalizedQty
            : Math.max(0, Number(((Number(stock.currentQty) || 0) + delta).toFixed(4)));
      } else {
        stock.currentQty = normalizedQty;
        if (normalizedQty > 0) {
          const inwardNumber = await getNextInwardNumber();
          await FeedStockInward.create({
            inwardNumber,
            inwardDate: new Date(),
            farm: stock.farm,
            item: stock.item,
            itemType: 'Feed Medicine',
            supplier: null,
            quantity: normalizedQty,
            uom: stock.baseUom,
            baseQty: normalizedQty,
            baseUom: stock.baseUom,
            batchNumber: cleanBatch,
            expiryDate: cleanExpiry,
            receiverName: String(req.user?.name || 'Admin Edit').trim(),
            status: 'ACTIVE',
            createdBy: req.user._id,
          });
        }
      }
    } else {
      stock.currentQty = normalizedQty;
      if (stock.stockCategory === 'FINISHED_FEED' && stock.formulation) {
        await syncBatchesToFarmQty(stock.farm, stock.formulation, normalizedQty);
      }
    }

    stock.lastUpdatedBy = req.user._id;
    await stock.save();

    return res.json({
      success: true,
      message: 'Stock details updated successfully.',
      stock,
    });
  } catch (err) {
    console.error('Error updating farm stock:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 6. RESET ALL Farm Transactions for Fresh Testing (Admin Only; clears Stock, In/Out History, Batches, Shed Entries, Audits & Transfers; keeps Masters, BOMs, Suppliers, Sheds & Flocks intact)
// POST /api/feed-med-raw/inward/reset-farm-data
export async function resetFarmTransactionData(req, res) {
  try {
    const { farm, confirmText } = req.body || {};
    if (String(confirmText || '').trim().toUpperCase() !== 'RESET') {
      return res.status(400).json({
        success: false,
        message: 'Confirmation failed. Please type RESET to proceed.',
      });
    }

    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    if (!canAccessFirm(req.user, farmId, 'feed-med-raw')) {
      return res.status(403).json({ success: false, message: 'You do not have access to this farm.' });
    }

    const firm = await Firm.findById(farmId).select('name').lean();

    // Reverse any General Medicine extras issued from COMPLETED production batches before wiping
    const batchesWithExtras = await FeedProductionBatch.find({
      farm: farmId,
      status: 'COMPLETED',
      'extraGeneralMedicines.0': { $exists: true },
    });
    for (const batch of batchesWithExtras) {
      await reverseExtraGeneralMedicines({ batch, userId: req.user._id });
    }

    const [shedRes, prodRes, inwRes, stockRes, auditRes, trfRes, flocks] = await Promise.all([
      DailyFlockShedEntry.deleteMany({ farm: farmId }),
      FeedProductionBatch.deleteMany({ farm: farmId }),
      FeedStockInward.deleteMany({ farm: farmId }),
      FarmStock.deleteMany({ farm: farmId }),
      FeedStockAudit.deleteMany({ farm: farmId }),
      FeedStockTransfer.deleteMany({ $or: [{ fromFarm: farmId }, { toFarm: farmId }] }),
      Flock.find({ farm: farmId }),
    ]);

    for (const flock of flocks) {
      flock.unplacedDailyMortalityFemale = 0;
      flock.unplacedDailyMortalityMale = 0;
      flock.dailyMortalityFemale = 0;
      flock.dailyMortalityMale = 0;
      flock.dailyMortalityTotal = 0;
      for (const p of flock.placements || []) {
        p.dailyMortalityFemale = 0;
        p.dailyMortalityMale = 0;
        p.dailyMortalityTotal = 0;
      }
      recomputeFlockTotals(flock);
      await flock.save();
    }

    return res.json({
      success: true,
      message: `Full reset done for ${firm?.name || 'Farm'}: cleared ${inwRes.deletedCount} Stock In, ${stockRes.deletedCount} Stock rows, ${prodRes.deletedCount} Feed Batches, ${shedRes.deletedCount} Shed Entries, ${auditRes.deletedCount} Audits, ${trfRes.deletedCount} Transfers. Master data preserved.`,
    });
  } catch (err) {
    console.error('Error resetting farm transaction data:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 7. BULK CREATE Stock Inwards (Multi-item / Excel import in one atomic request)
// POST /api/feed-med-raw/inward/bulk
export async function bulkCreateStockInwards(req, res) {
  try {
    const {
      inwardDate,
      farm,
      supplier,
      receiverName = '',
      entries = [],
    } = req.body || {};

    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    if (!canAccessFirm(req.user, farmId, 'feed-med-raw')) {
      return res.status(403).json({ success: false, message: 'You do not have access to this farm.' });
    }

    const dateCheck = validateEntryDateWindow(inwardDate, req.user?.role, 'Stock In Date');
    if (dateCheck.error) {
      return res.status(dateCheck.status).json({ success: false, message: dateCheck.error });
    }

    let supplierId = null;
    if (supplier) {
      if (!mongoose.Types.ObjectId.isValid(supplier)) {
        return res.status(400).json({ success: false, message: 'Invalid Supplier ID.' });
      }
      const supExists = await FeedSupplier.exists({ _id: supplier, active: true });
      if (!supExists) {
        return res.status(404).json({ success: false, message: 'Active supplier not found.' });
      }
      supplierId = supplier;
    }

    const nonZeroEntries = Array.isArray(entries)
      ? entries.filter((row) => Number(row?.quantity) > 0)
      : [];

    if (nonZeroEntries.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Enter a quantity (> 0) for at least one item.',
      });
    }

    const itemIds = nonZeroEntries
      .map((r) => r?.item)
      .filter((id) => id && mongoose.Types.ObjectId.isValid(id));

    const masterDocs = await FeedMedRawMaster.find({
      _id: { $in: itemIds },
      isActive: true,
    }).lean();
    const masterMap = new Map(masterDocs.map((m) => [String(m._id), m]));

    // Validate all rows upfront before writing any document
    const validatedRows = [];
    for (let i = 0; i < nonZeroEntries.length; i += 1) {
      const row = nonZeroEntries[i];
      const masterItem = row?.item ? masterMap.get(String(row.item)) : null;
      if (!masterItem) {
        return res.status(400).json({
          success: false,
          message: `Row ${i + 1}: Active master item not found.`,
        });
      }

      const qtyNum = Number(row.quantity);
      if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
        return res.status(400).json({
          success: false,
          message: `${masterItem.name}: Quantity must be greater than 0.`,
        });
      }

      const entryUom = (row.uom || masterItem.uom || 'kg').toLowerCase().trim();
      const { baseQty, baseUom } = toBaseQuantity(qtyNum, entryUom);
      const { baseUom: masterBaseUom } = toBaseQuantity(1, masterItem.uom);

      if (baseUom !== masterBaseUom) {
        return res.status(400).json({
          success: false,
          message: `Unit mismatch for "${masterItem.name}": tracked in ${masterBaseUom}, got ${entryUom}.`,
        });
      }

      const batchNumber =
        masterItem.itemType === 'Feed Medicine' ? String(row.batchNumber || '').trim() : '';
      const expiryDate =
        masterItem.itemType === 'Feed Medicine' ? String(row.expiryDate || '').trim() : '';

      if (masterItem.itemType === 'Feed Medicine') {
        if (!batchNumber) {
          return res.status(400).json({
            success: false,
            message: `${masterItem.name}: Batch Number is required for Feed Medicine.`,
          });
        }
        if (!expiryDate) {
          return res.status(400).json({
            success: false,
            message: `${masterItem.name}: Expiry Date is required for Feed Medicine.`,
          });
        }
      }

      validatedRows.push({
        masterItem,
        qtyNum,
        entryUom,
        baseQty,
        baseUom,
        batchNumber,
        expiryDate,
        stockCategory:
          masterItem.itemType === 'Feed Medicine' ? 'FEED_MEDICINE' : 'RAW_MATERIAL',
      });
    }

    let seq = await getNextInwardNumberStart();
    const cleanReceiver = String(receiverName || req.user?.name || '').trim();

    const docsToCreate = validatedRows.map((v) => {
      const inwardNumber = `INW-${String(seq).padStart(4, '0')}`;
      seq += 1;
      return {
        inwardNumber,
        inwardDate: dateCheck.date,
        farm: farmId,
        item: v.masterItem._id,
        itemType: v.masterItem.itemType,
        supplier: supplierId,
        quantity: v.qtyNum,
        uom: v.entryUom,
        baseQty: v.baseQty,
        baseUom: v.baseUom,
        batchNumber: v.batchNumber,
        expiryDate: v.expiryDate,
        receiverName: cleanReceiver,
        status: 'ACTIVE',
        createdBy: req.user._id,
      };
    });

    const createdInwards = await FeedStockInward.insertMany(docsToCreate);

    // Aggregate FarmStock increments per item
    const incByItem = new Map();
    for (const v of validatedRows) {
      const key = String(v.masterItem._id);
      const prev = incByItem.get(key);
      if (prev) {
        prev.baseQty = Number((prev.baseQty + v.baseQty).toFixed(4));
      } else {
        incByItem.set(key, {
          itemId: v.masterItem._id,
          stockCategory: v.stockCategory,
          baseQty: v.baseQty,
          baseUom: v.baseUom,
        });
      }
    }

    const stockBulkOps = Array.from(incByItem.values()).map((agg) => ({
      updateOne: {
        filter: { farm: farmId, item: agg.itemId },
        update: {
          $setOnInsert: {
            farm: farmId,
            stockCategory: agg.stockCategory,
            item: agg.itemId,
            formulation: null,
            baseUom: agg.baseUom,
          },
          $set: { lastUpdatedBy: req.user._id },
          $inc: { currentQty: agg.baseQty },
        },
        upsert: true,
      },
    }));

    if (stockBulkOps.length > 0) {
      await FarmStock.bulkWrite(stockBulkOps);
    }

    const firmDoc = await Firm.findById(farmId).select('name').lean();

    return res.status(201).json({
      success: true,
      count: createdInwards.length,
      message: `Bulk Stock In saved: ${createdInwards.length} items added to ${firmDoc?.name || 'Farm'}.`,
    });
  } catch (err) {
    console.error('Error creating bulk stock inwards:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}