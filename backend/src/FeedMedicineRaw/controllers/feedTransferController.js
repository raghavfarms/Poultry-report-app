import mongoose from 'mongoose';
import FeedStockTransfer from '../models/FeedStockTransfer.js';
import FeedStockInward from '../models/FeedStockInward.js';
import FarmStock from '../models/FarmStock.js';
import FeedMedRawMaster from '../models/FeedMedRawMaster.js';
import Firm from '../../models/Firm.js';
import { canAccessFirm } from '../../middleware/auth.js';
import { getPermittedFirmsForModule } from '../../utils/userFirms.js';
import { getNextInwardNumber } from '../services/stockUnitService.js';

function getTodayYMD() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function roundQty(val) {
  return Number(Number(val || 0).toFixed(4));
}

async function generateNextTransferNumber(seqOffset = 0) {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const prefix = `TRF-FMR-${y}${m}${d}-`; 

  const latest = await FeedStockTransfer.findOne({
    transferNumber: { $regex: `^${prefix}` },
  })
    .sort({ transferNumber: -1 })
    .select('transferNumber')
    .lean();

  let nextNum = 1;
  if (latest?.transferNumber) {
    const parts = latest.transferNumber.split('-');
    const parsed = parseInt(parts[parts.length - 1], 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      nextNum = parsed + 1;
    }
  }
  return `${prefix}${String(nextNum + seqOffset).padStart(3, '0')}`;
}

async function restoreTransferSourceStock(transfer) {
  const qty = roundQty(transfer.quantity);
  if (qty <= 0) return;

  await FarmStock.findOneAndUpdate(
    { farm: transfer.fromFarm, item: transfer.item },
    {
      $setOnInsert: {
        farm: transfer.fromFarm,
        item: transfer.item,
        stockCategory: transfer.stockCategory,
        baseUom: transfer.baseUom,
      },
      $inc: { currentQty: qty },
    },
    { upsert: true, new: true }
  );

  if (transfer.stockCategory === 'FEED_MEDICINE' && transfer.sourceInward) {
    await FeedStockInward.findByIdAndUpdate(transfer.sourceInward, {
      $inc: { baseQty: qty },
    });
  }
}

/**
 * GET /api/feed-med-raw/transfers/destination-farms
 * Returns all active poultry farms so any user can pick a destination farm for a transfer request.
 */
export async function getTransferDestinationFirms(req, res) {
  try {
    const firms = await Firm.find({ active: true, code: { $ne: 'OFFICE' } })
      .select('_id name code')
      .sort({ name: 1 })
      .lean();
    return res.json({ firms });
  } catch (err) {
    console.error('getTransferDestinationFirms error:', err);
    return res.status(500).json({ message: 'Failed to load destination farms.' });
  }
}

/**
 * GET /api/feed-med-raw/transfers/available-stock?farm=<firmId>&category=ALL|RAW_MATERIAL|FEED_MEDICINE
 * Returns transferable Raw Material totals and active non-expired Feed Medicine batches for a farm.
 */
export async function getAvailableStockForTransfer(req, res) {
  try {
    const { farm, category = 'ALL' } = req.query;
    if (!farm || !mongoose.isValidObjectId(farm)) {
      return res.status(400).json({ message: 'Valid farm ID is required.' });
    }
    if (!canAccessFirm(req.user, farm, 'feed-med-raw')) {
      return res.status(403).json({ message: 'You do not have access to this farm.' });
    }

    const stockFilter = { farm, currentQty: { $gt: 0 } };
    if (category === 'RAW_MATERIAL' || category === 'FEED_MEDICINE') {
      stockFilter.stockCategory = category;
    }

    const [stocks, activeMedInwards] = await Promise.all([
      FarmStock.find(stockFilter)
        .populate('item', 'name code itemType companyName uom packagingType packSize category isActive')
        .sort({ updatedAt: -1 })
        .lean(),
      category === 'RAW_MATERIAL'
        ? Promise.resolve([])
        : FeedStockInward.find({
            farm,
            itemType: 'Feed Medicine',
            status: 'ACTIVE',
            baseQty: { $gt: 0 },
          })
            .sort({ expiryDate: 1, inwardDate: 1, createdAt: 1 })
            .lean(),
    ]);

    const todayStr = getTodayYMD();
    const batchesByItem = new Map();

    for (const inw of activeMedInwards) {
      if (inw.expiryDate && inw.expiryDate < todayStr) {
        continue; // Exclude expired batches from transfer
      }
      const key = String(inw.item);
      if (!batchesByItem.has(key)) batchesByItem.set(key, []);
      batchesByItem.get(key).push({
        inwardId: inw._id,
        inwardNumber: inw.inwardNumber,
        batchNumber: inw.batchNumber || '',
        expiryDate: inw.expiryDate || '',
        availableQty: roundQty(inw.baseQty),
        baseUom: inw.baseUom || 'kg',
      });
    }

    const items = [];
    for (const st of stocks) {
      if (!st.item || st.item.isActive === false) continue;
      if (st.stockCategory === 'RAW_MATERIAL') {
        const qty = roundQty(st.currentQty);
        if (qty <= 0) continue;
        items.push({
          item: st.item,
          stockCategory: 'RAW_MATERIAL',
          baseUom: st.baseUom || 'kg',
          currentQty: qty,
          transferableQty: qty,
          batches: [],
        });
      } else if (st.stockCategory === 'FEED_MEDICINE') {
        const batches = batchesByItem.get(String(st.item._id)) || [];
        const batchSum = roundQty(batches.reduce((s, b) => s + b.availableQty, 0));
        const cappedTotal = roundQty(Math.min(Number(st.currentQty || 0), batchSum));
        if (cappedTotal <= 0 || batches.length === 0) continue;
        items.push({
          item: st.item,
          stockCategory: 'FEED_MEDICINE',
          baseUom: st.baseUom || 'kg',
          currentQty: roundQty(st.currentQty),
          transferableQty: cappedTotal,
          batches,
        });
      }
    }

    return res.json({ items });
  } catch (err) {
    console.error('getAvailableStockForTransfer error:', err);
    return res.status(500).json({ message: 'Failed to load transferable stock.' });
  }
}

/**
 * POST /api/feed-med-raw/transfers
 * Initiates inter-farm transfer for Raw Material (single qty) or Feed Medicine (batch selections).
 * Immediately deducts source stock to hold while awaiting Admin/Developer approval.
 */
export async function createFeedTransfer(req, res) {
  const reservedInwards = [];
  let deductedFarmStock = false;
  let deductedFarmStockQty = 0;

  try {
    const {
      fromFarm,
      toFarm,
      stockCategory,
      item,
      quantity,
      batches,
      carriedBy = '',
      notes = '',
    } = req.body;

    if (!fromFarm || !toFarm || !item || !stockCategory) {
      return res.status(400).json({ message: 'fromFarm, toFarm, stockCategory, and item are required.' });
    }
    if (!canAccessFirm(req.user, fromFarm, 'feed-med-raw')) {
      return res.status(403).json({ message: 'You do not have access to transfer from this farm.' });
    }
    if (String(fromFarm) === String(toFarm)) {
      return res.status(400).json({ message: 'Source and destination farms must be different.' });
    }
    if (!['RAW_MATERIAL', 'FEED_MEDICINE'].includes(stockCategory)) {
      return res.status(400).json({ message: 'stockCategory must be RAW_MATERIAL or FEED_MEDICINE.' });
    }

    const [fromFirmDoc, toFirmDoc, itemDoc] = await Promise.all([
      Firm.findById(fromFarm).select('name').lean(),
      Firm.findById(toFarm).select('name').lean(),
      FeedMedRawMaster.findById(item).lean(),
    ]);

    if (!fromFirmDoc || !toFirmDoc) {
      return res.status(404).json({ message: 'Source or destination farm not found.' });
    }
    if (!itemDoc) {
      return res.status(404).json({ message: 'Selected item not found.' });
    }

    const expectedType = stockCategory === 'RAW_MATERIAL' ? 'Raw Material' : 'Feed Medicine';
    if (itemDoc.itemType !== expectedType) {
      return res.status(400).json({ message: `Item "${itemDoc.name}" is ${itemDoc.itemType}, not ${expectedType}.` });
    }

    const baseUom = ['ltr', 'ml'].includes(String(itemDoc.uom).toLowerCase()) ? 'ltr' : 'kg';
    const createdTransfers = [];

    if (stockCategory === 'RAW_MATERIAL') {
      const qty = roundQty(quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        return res.status(400).json({ message: 'Transfer quantity must be greater than 0.' });
      }

      const updatedStock = await FarmStock.findOneAndUpdate(
        {
          farm: fromFarm,
          item,
          stockCategory: 'RAW_MATERIAL',
          currentQty: { $gte: qty },
        },
        { $inc: { currentQty: -qty } },
        { new: true }
      );

      if (!updatedStock) {
        return res.status(400).json({ message: `Insufficient Raw Material stock at ${fromFirmDoc.name}.` });
      }
      deductedFarmStock = true;
      deductedFarmStockQty = qty;

      const transferNumber = await generateNextTransferNumber(0);
      const transfer = await FeedStockTransfer.create({
        transferNumber,
        transferDate: new Date(),
        fromFarm,
        toFarm,
        stockCategory: 'RAW_MATERIAL',
        item,
        itemType: 'Raw Material',
        quantity: qty,
        baseUom: updatedStock.baseUom || baseUom,
        status: 'PENDING',
        transportDetails: {
          carriedBy: String(carriedBy || '').trim(),
          notes: String(notes || '').trim(),
        },
        requestedBy: req.user._id,
        requestedByName: req.user.name || req.user.email || '',
      });
      createdTransfers.push(transfer);
    } else {
      // FEED_MEDICINE: require valid batch breakdown
      const batchList = Array.isArray(batches) ? batches : [];
      const cleanBatches = batchList
        .map((b) => ({
          inwardId: b.inwardId,
          quantity: roundQty(b.quantity),
        }))
        .filter((b) => b.inwardId && Number.isFinite(b.quantity) && b.quantity > 0);

      if (cleanBatches.length === 0) {
        return res.status(400).json({ message: 'Please select at least one valid Feed Medicine batch with quantity > 0.' });
      }

      const todayStr = getTodayYMD();
      const totalRequested = roundQty(cleanBatches.reduce((s, b) => s + b.quantity, 0));

      // Verify farm stock first and reserve batches atomically
      for (const b of cleanBatches) {
        const inwardDoc = await FeedStockInward.findOne({
          _id: b.inwardId,
          farm: fromFarm,
          item,
          itemType: 'Feed Medicine',
          status: 'ACTIVE',
        }).lean();

        if (!inwardDoc) {
          throw new Error('Selected Feed Medicine batch was not found at source farm.');
        }
        if (inwardDoc.expiryDate && inwardDoc.expiryDate < todayStr) {
          throw new Error(`Batch ${inwardDoc.batchNumber || inwardDoc.inwardNumber} is expired and cannot be transferred.`);
        }

        const updatedInward = await FeedStockInward.findOneAndUpdate(
          {
            _id: b.inwardId,
            farm: fromFarm,
            status: 'ACTIVE',
            baseQty: { $gte: b.quantity },
          },
          { $inc: { baseQty: -b.quantity } },
          { new: true }
        );

        if (!updatedInward) {
          throw new Error(`Insufficient stock in batch ${inwardDoc.batchNumber || inwardDoc.inwardNumber}.`);
        }
        reservedInwards.push({ inwardId: b.inwardId, quantity: b.quantity, doc: inwardDoc });
      }

      const updatedFarmStock = await FarmStock.findOneAndUpdate(
        {
          farm: fromFarm,
          item,
          stockCategory: 'FEED_MEDICINE',
          currentQty: { $gte: totalRequested },
        },
        { $inc: { currentQty: -totalRequested } },
        { new: true }
      );

      if (!updatedFarmStock) {
        throw new Error(`Insufficient Feed Medicine stock balance at ${fromFirmDoc.name}.`);
      }
      deductedFarmStock = true;
      deductedFarmStockQty = totalRequested;

      for (let idx = 0; idx < reservedInwards.length; idx++) {
        const entry = reservedInwards[idx];
        const transferNumber = await generateNextTransferNumber(idx);
        const trf = await FeedStockTransfer.create({
          transferNumber,
          transferDate: new Date(),
          fromFarm,
          toFarm,
          stockCategory: 'FEED_MEDICINE',
          item,
          itemType: 'Feed Medicine',
          sourceInward: entry.inwardId,
          supplier: entry.doc.supplier || null,
          batchNumber: entry.doc.batchNumber || '',
          expiryDate: entry.doc.expiryDate || '',
          quantity: entry.quantity,
          baseUom: entry.doc.baseUom || baseUom,
          status: 'PENDING',
          transportDetails: {
            carriedBy: String(carriedBy || '').trim(),
            notes: String(notes || '').trim(),
          },
          requestedBy: req.user._id,
          requestedByName: req.user.name || req.user.email || '',
        });
        createdTransfers.push(trf);
      }
    }

    return res.status(201).json({
      message: `${createdTransfers.length} transfer request(s) sent to ${toFirmDoc.name}.`,
      transfers: createdTransfers,
    });
  } catch (err) {
    // Rollback any reserved stock if an error occurred mid-flight
    try {
      for (const r of reservedInwards) {
        await FeedStockInward.findByIdAndUpdate(r.inwardId, { $inc: { baseQty: r.quantity } });
      }
      if (deductedFarmStock && deductedFarmStockQty > 0 && req.body?.fromFarm && req.body?.item) {
        await FarmStock.findOneAndUpdate(
          { farm: req.body.fromFarm, item: req.body.item },
          { $inc: { currentQty: deductedFarmStockQty } }
        );
      }
    } catch (rollbackErr) {
      console.error('createFeedTransfer rollback failed:', rollbackErr);
    }
    const status = err.message && !err.message.includes('Cast') ? 400 : 500;
    return res.status(status).json({ message: err.message || 'Failed to create stock transfer.' });
  }
}

/**
 * GET /api/feed-med-raw/transfers
 * List transfer history with optional filters (?farm, ?status, ?stockCategory)
 */
export async function getFeedTransfers(req, res) {
  try {
    const { farm, status, stockCategory, direction = '', search = '', limit = 250 } = req.query;
    const filter = {};
    if (farm && mongoose.isValidObjectId(farm)) {
      if (!canAccessFirm(req.user, farm, 'feed-med-raw')) {
        return res.status(403).json({ message: 'You do not have access to this farm.' });
      }
      if (direction === 'incoming') {
        filter.toFarm = farm;
      } else if (direction === 'outgoing') {
        filter.fromFarm = farm;
      } else {
        filter.$or = [{ fromFarm: farm }, { toFarm: farm }];
      }
    } else {
      const permitted = getPermittedFirmsForModule(req.user, 'feed-med-raw');
      if (permitted !== null) {
        filter.$or = [{ fromFarm: { $in: permitted } }, { toFarm: { $in: permitted } }];
      }
    }
    if (status && ['PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED'].includes(status)) {
      filter.status = status;
    }
    if (stockCategory && ['RAW_MATERIAL', 'FEED_MEDICINE'].includes(stockCategory)) {
      filter.stockCategory = stockCategory;
    }

    let transfers = await FeedStockTransfer.find(filter)
      .populate('fromFarm', 'name code')
      .populate('toFarm', 'name code')
      .populate('item', 'name code itemType uom companyName')
      .populate('requestedBy', 'name email role')
      .populate('actionedBy', 'name email role')
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(Number(limit) || 250, 1), 500))
      .lean();

    const q = String(search || '').trim().toLowerCase();
    if (q) {
      transfers = transfers.filter((t) => {
        const fields = [
          t.transferNumber,
          t.batchNumber,
          t.item?.name,
          t.item?.code,
          t.fromFarm?.name,
          t.toFarm?.name,
          t.requestedByName,
          t.actionedByName,
          t.transportDetails?.carriedBy,
        ];
        return fields.some((f) => String(f || '').toLowerCase().includes(q));
      });
    }

    return res.json({ transfers });
  } catch (err) {
    console.error('getFeedTransfers error:', err);
    return res.status(500).json({ message: 'Failed to load transfers.' });
  }
}

/**
 * GET /api/feed-med-raw/transfers/pending
 * Returns PENDING transfers for inbox badge and modal (?farm optional)
 */
export async function getPendingFeedTransfers(req, res) {
  try {
    const { farm } = req.query;
    const filter = { status: 'PENDING' };
    if (farm && mongoose.isValidObjectId(farm)) {
      if (!canAccessFirm(req.user, farm, 'feed-med-raw')) {
        return res.status(403).json({ message: 'You do not have access to this farm.' });
      }
      filter.$or = [{ fromFarm: farm }, { toFarm: farm }];
    } else {
      const permitted = getPermittedFirmsForModule(req.user, 'feed-med-raw');
      if (permitted !== null) {
        filter.$or = [{ fromFarm: { $in: permitted } }, { toFarm: { $in: permitted } }];
      }
    }

    const transfers = await FeedStockTransfer.find(filter)
      .populate('fromFarm', 'name code')
      .populate('toFarm', 'name code')
      .populate('item', 'name code itemType uom companyName')
      .populate('requestedBy', 'name email role')
      .sort({ createdAt: -1 })
      .lean();

    return res.json({ transfers });
  } catch (err) {
    console.error('getPendingFeedTransfers error:', err);
    return res.status(500).json({ message: 'Failed to load pending transfers.' });
  }
}

/**
 * PATCH /api/feed-med-raw/transfers/:id/accept
 * Admin/Developer ONLY: approves transfer and credits stock to destination farm.
 */
export async function acceptFeedTransfer(req, res) {
  try {
    if (!['admin', 'developer'].includes(req.user?.role)) {
      return res.status(403).json({
        message: 'Only Admin or Developer can approve transfer requests.',
      });
    }
    const { id } = req.params;
    const transfer = await FeedStockTransfer.findOneAndUpdate(
      { _id: id, status: 'PENDING' },
      {
        $set: {
          status: 'ACCEPTED',
          actionedBy: req.user._id,
          actionedByName: req.user.name || req.user.email || '',
          actionedAt: new Date(),
        },
      },
      { new: true }
    );

    if (!transfer) {
      const existing = await FeedStockTransfer.findById(id).select('status').lean();
      if (!existing) return res.status(404).json({ message: 'Transfer request not found.' });
      return res.status(400).json({ message: `Transfer request is already ${existing.status}.` });
    }

    const fromFirm = await Firm.findById(transfer.fromFarm).select('name').lean();

    if (transfer.stockCategory === 'RAW_MATERIAL') {
      await FarmStock.findOneAndUpdate(
        { farm: transfer.toFarm, item: transfer.item },
        {
          $setOnInsert: {
            farm: transfer.toFarm,
            item: transfer.item,
            stockCategory: 'RAW_MATERIAL',
            baseUom: transfer.baseUom,
          },
          $inc: { currentQty: transfer.quantity },
        },
        { upsert: true, new: true }
      );
    } else {
      const inwardNumber = await getNextInwardNumber();
      const destInward = await FeedStockInward.create({
        inwardNumber,
        inwardDate: new Date(),
        farm: transfer.toFarm,
        item: transfer.item,
        itemType: 'Feed Medicine',
        supplier: transfer.supplier || null,
        quantity: transfer.quantity,
        uom: transfer.baseUom,
        baseQty: transfer.quantity,
        baseUom: transfer.baseUom,
        batchNumber: transfer.batchNumber || '',
        expiryDate: transfer.expiryDate || '',
        receiverName: `Transfer (${fromFirm?.name || 'Other Farm'})`,
        status: 'ACTIVE',
        createdBy: req.user._id,
      });

      await FarmStock.findOneAndUpdate(
        { farm: transfer.toFarm, item: transfer.item },
        {
          $setOnInsert: {
            farm: transfer.toFarm,
            item: transfer.item,
            stockCategory: 'FEED_MEDICINE',
            baseUom: transfer.baseUom,
          },
          $inc: { currentQty: transfer.quantity },
        },
        { upsert: true, new: true }
      );

      transfer.destinationInward = destInward._id;
      await transfer.save();
    }

    const populated = await FeedStockTransfer.findById(transfer._id)
      .populate('fromFarm', 'name code')
      .populate('toFarm', 'name code')
      .populate('item', 'name code itemType uom')
      .lean();

    return res.json({ message: 'Transfer approved and added to destination stock.', transfer: populated });
  } catch (err) {
    console.error('acceptFeedTransfer error:', err);
    return res.status(500).json({ message: err.message || 'Failed to approve transfer.' });
  }
}

/**
 * PATCH /api/feed-med-raw/transfers/:id/reject
 * Admin/Developer ONLY: declines transfer and returns held stock to source farm.
 */
export async function rejectFeedTransfer(req, res) {
  try {
    if (!['admin', 'developer'].includes(req.user?.role)) {
      return res.status(403).json({
        message: 'Only Admin or Developer can decline transfer requests.',
      });
    }
    const { id } = req.params;
    const reason = String(req.body?.reason || '').trim();

    const transfer = await FeedStockTransfer.findOneAndUpdate(
      { _id: id, status: 'PENDING' },
      {
        $set: {
          status: 'REJECTED',
          rejectionReason: reason,
          actionedBy: req.user._id,
          actionedByName: req.user.name || req.user.email || '',
          actionedAt: new Date(),
        },
      },
      { new: true }
    );

    if (!transfer) {
      const existing = await FeedStockTransfer.findById(id).select('status').lean();
      if (!existing) return res.status(404).json({ message: 'Transfer request not found.' });
      return res.status(400).json({ message: `Transfer request is already ${existing.status}.` });
    }

    await restoreTransferSourceStock(transfer);

    return res.json({ message: 'Transfer declined and stock restored to source farm.', transfer });
  } catch (err) {
    console.error('rejectFeedTransfer error:', err);
    return res.status(500).json({ message: 'Failed to decline transfer.' });
  }
}

/**
 * PATCH /api/feed-med-raw/transfers/:id/cancel
 * Requester (who initiated) or Admin/Developer: cancels PENDING transfer & restores source stock.
 */
export async function cancelFeedTransfer(req, res) {
  try {
    const { id } = req.params;
    const existing = await FeedStockTransfer.findById(id);
    if (!existing) {
      return res.status(404).json({ message: 'Transfer request not found.' });
    }

    const isAdminOrDev = ['admin', 'developer'].includes(req.user?.role);
    const isRequester = String(existing.requestedBy) === String(req.user?._id);
    if (!isAdminOrDev && !isRequester) {
      return res.status(403).json({ message: 'Only the requester or Admin/Developer can cancel this transfer.' });
    }

    const transfer = await FeedStockTransfer.findOneAndUpdate(
      { _id: id, status: 'PENDING' },
      {
        $set: {
          status: 'CANCELLED',
          actionedBy: req.user._id,
          actionedByName: req.user.name || req.user.email || '',
          actionedAt: new Date(),
        },
      },
      { new: true }
    );

    if (!transfer) {
      return res.status(400).json({ message: `Transfer request is already ${existing.status}.` });
    }

    await restoreTransferSourceStock(transfer);

    return res.json({ message: 'Transfer cancelled and stock restored to source farm.', transfer });
  } catch (err) {
    console.error('cancelFeedTransfer error:', err);
    return res.status(500).json({ message: 'Failed to cancel transfer.' });
  }
}
