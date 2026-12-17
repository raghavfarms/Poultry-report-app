import mongoose from 'mongoose';
import FeedStockInward from '../models/FeedStockInward.js';
import FarmStock from '../models/FarmStock.js';
import FeedMedRawMaster from '../models/FeedMedRawMaster.js';
import FeedSupplier from '../models/FeedSupplier.js';
import Firm from '../../models/Firm.js';
import { toBaseQuantity, getNextInwardNumber } from '../services/stockUnitService.js';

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

    const inwardNumber = await getNextInwardNumber();

    const inward = await FeedStockInward.create({
      inwardNumber,
      inwardDate: new Date(),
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
      filter.farm = farm;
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

// 3. CANCEL Stock Inward (Atomic reversal; blocks if stock already consumed)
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

    // Atomically deduct ONLY if sufficient currentQty remains
    const decremented = await FarmStock.findOneAndUpdate(
      {
        farm: inward.farm,
        item: inward.item,
        currentQty: { $gte: inward.baseQty },
      },
      {
        $inc: { currentQty: -inward.baseQty },
        $set: { lastUpdatedBy: req.user._id },
      },
      { new: true }
    );

    if (!decremented) {
      return res.status(400).json({
        success: false,
        message: 'Cannot cancel: part of this inward stock has already been consumed in FeedMill.',
      });
    }

    inward.status = 'CANCELLED';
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
      filter.farm = farm;
    }
    if (stockCategory && stockCategory !== 'All') {
      filter.stockCategory = stockCategory;
    }

    const stocks = await FarmStock.find(filter)
      .populate('farm', 'name code')
      .populate('item', 'code name itemType uom reorderLevel packagingType packSize')
      .populate('formulation', 'bomNumber feedName feedType targetBatchSize')
      .sort({ updatedAt: -1 })
      .lean();

    // Attach active batch & expiry details for Feed Medicine rows (FEFO ordered)
    const medInwardFilter = {
      status: 'ACTIVE',
      itemType: 'Feed Medicine',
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
      } else {
        list.push({
          batchNumber: batchNo,
          expiryDate: exp,
          qty: Number(inw.baseQty) || 0,
          uom: inw.baseUom || 'kg',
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
      const rawBatches =
        s.stockCategory === 'FEED_MEDICINE' && itemId
          ? (batchesByKey.get(`${farmId}:${itemId}`) || []).map((b) => {
              const meta = getExpiryMeta(b.expiryDate);
              return { ...b, daysLeft: meta.daysLeft, status: meta.status };
            })
          : [];

      rawBatches.sort((a, b) => (a.expiryDate || '9999-99-99').localeCompare(b.expiryDate || '9999-99-99'));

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

    return res.json({ success: true, count: enriched.length, stocks: enriched });
  } catch (err) {
    console.error('Error fetching farm stocks:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}