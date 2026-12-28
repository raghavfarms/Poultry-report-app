import mongoose from 'mongoose';
import FarmStock from '../models/FarmStock.js';
import FeedStockInward from '../models/FeedStockInward.js';
import FeedProductionBatch from '../models/FeedProductionBatch.js';
import FeedStockTransfer from '../models/FeedStockTransfer.js';
import FeedStockAudit from '../models/FeedStockAudit.js';
import Firm from '../../models/Firm.js';
import { toBaseQuantity } from '../services/stockUnitService.js';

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

const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

function toYMD(val) {
  if (!val) return '';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) {
    return val.slice(0, 10);
  }
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return '';
  return IST_DATE_FMT.format(dt);
}

function roundQty(val) {
  const n = Number(val) || 0;
  const rounded = Number(n.toFixed(3));
  return Math.abs(rounded) < 0.0005 ? 0 : rounded;
}

function splitPacksAndLoose(totalQty, packSize = 1) {
  const total = roundQty(totalQty);
  const pSize = Number(packSize) > 1 ? Number(packSize) : 1;
  if (pSize <= 1) {
    return { packs: total, loose: 0, total };
  }
  const packs = Math.floor((total + 0.0001) / pSize);
  const loose = roundQty(total - packs * pSize);
  return { packs, loose, total };
}

function ensureRegisterRow(map, { key, stockCategory, itemDoc, baseUom, nowQty = 0 }) {
  if (!map.has(key)) {
    const packSize =
      stockCategory === 'FEED_MEDICINE' ? Math.max(1, Number(itemDoc?.packSize) || 1) : 1;
    const packagingType = itemDoc?.packagingType || 'Bag';

    map.set(key, {
      key,
      stockCategory: stockCategory || 'RAW_MATERIAL',
      itemId: itemDoc?._id ? String(itemDoc._id) : null,
      name: itemDoc?.name || 'Item',
      code: itemDoc?.code || '',
      baseUom: baseUom || 'kg',
      packSize,
      packagingType,
      packUom: itemDoc?.uom || baseUom || 'kg',
      nowQty: Number(nowQty) || 0,
      inPeriod: 0,
      outPeriod: 0,
      inAfter: 0,
      outAfter: 0,
      auditDeltaFromAndAfter: 0,
      issuedTargets: new Map(),
    });
  }
  return map.get(key);
}

function applyMovement(row, { dateYmd, fromDate, toDate, direction, qty, targetMeta }) {
  if (!dateYmd || qty <= 0) return;
  if (dateYmd > toDate) {
    if (direction === 'IN') row.inAfter += qty;
    else row.outAfter += qty;
    return;
  }
  if (dateYmd >= fromDate && dateYmd <= toDate) {
    if (direction === 'IN') {
      row.inPeriod += qty;
    } else {
      row.outPeriod += qty;
      if (targetMeta?.label) {
        const tKey = `${targetMeta.kind || 'FEED'}::${targetMeta.label}::${targetMeta.batchNo || ''}`;
        const prev = row.issuedTargets.get(tKey);
        if (prev) {
          prev.qty = roundQty(prev.qty + qty);
        } else {
          row.issuedTargets.set(tKey, {
            kind: targetMeta.kind || 'FEED',
            label: targetMeta.label,
            batchNo: targetMeta.batchNo || '',
            qty: roundQty(qty),
          });
        }
      }
    }
  }
}

/**
 * GET /api/feed-med-raw/inward/register?farm=...&date=YYYY-MM-DD&stockCategory=All
 * Tracks Raw Materials and Feed Medicines with Opening, Received, SubTotal, Issued,
 * Closing Balance, and 2-step Physical Audit (User Save -> Admin Approve -> Stock Update).
 */
export async function getFeedStockRegister(req, res) {
  try {
    const farmId = await resolveFarmId(req.query.farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }

    const todayYmd = IST_DATE_FMT.format(new Date());
    const singleDate = toYMD(req.query.date);
    let fromDate = singleDate || toYMD(req.query.fromDate) || todayYmd;
    let toDate = singleDate || toYMD(req.query.toDate) || fromDate;
    if (fromDate > toDate) {
      const tmp = fromDate;
      fromDate = toDate;
      toDate = tmp;
    }
    const categoryFilter = req.query.stockCategory || 'All';

    const [stocks, inwards, productions, transfers, approvedAudits, currentDateAudit] =
      await Promise.all([
        FarmStock.find({
          farm: farmId,
          stockCategory: { $in: ['RAW_MATERIAL', 'FEED_MEDICINE'] },
        })
          .populate('item', 'code name itemType uom packSize packagingType')
          .lean(),
        FeedStockInward.find({ farm: farmId, status: 'ACTIVE' })
          .populate('item', 'code name itemType uom packSize packagingType')
          .lean(),
        FeedProductionBatch.find({ farm: farmId, status: 'COMPLETED' })
          .populate('formulation', 'bomNumber feedName')
          .populate('ingredientsUsed.item', 'code name itemType uom packSize packagingType')
          .lean(),
        FeedStockTransfer.find({
          $or: [
            { toFarm: farmId, status: 'ACCEPTED' },
            { fromFarm: farmId, status: { $in: ['PENDING', 'ACCEPTED'] } },
          ],
        })
          .populate('item', 'code name itemType uom packSize packagingType')
          .populate('fromFarm', 'name')
          .populate('toFarm', 'name')
          .lean(),
        FeedStockAudit.find({
          farm: farmId,
          status: 'APPROVED',
          date: { $gte: toDate },
        }).lean(),
        FeedStockAudit.findOne({ farm: farmId, date: toDate }).lean(),
      ]);

    const rowsMap = new Map();

    // 1. Seed existing Raw Material & Feed Medicine FarmStock records (authoritative live balance)
    for (const s of stocks) {
      const refId = s.item?._id || s.item;
      if (!refId) continue;
      ensureRegisterRow(rowsMap, {
        key: `ITEM:${String(refId)}`,
        stockCategory: s.stockCategory,
        itemDoc: s.item,
        baseUom: s.baseUom || 'kg',
        nowQty: Number(s.currentQty) || 0,
      });
    }

    // 2. Collect destinationInward IDs from ACCEPTED incoming transfers to avoid double-counting
    const acceptedDestInwardIds = new Set();
    for (const t of transfers) {
      const isIncoming = String(t.toFarm?._id || t.toFarm) === String(farmId) && t.status === 'ACCEPTED';
      if (isIncoming && t.destinationInward) {
        acceptedDestInwardIds.add(String(t.destinationInward));
      }
    }

    // 3. Direct Stock Inwards
    for (const inw of inwards) {
      if (acceptedDestInwardIds.has(String(inw._id))) continue;
      const itemId = inw.item?._id || inw.item;
      if (!itemId) continue;
      const cat = inw.itemType === 'Feed Medicine' ? 'FEED_MEDICINE' : 'RAW_MATERIAL';
      const { baseQty, baseUom } = toBaseQuantity(inw.quantity, inw.uom || inw.baseUom || 'kg');
      const row = ensureRegisterRow(rowsMap, {
        key: `ITEM:${String(itemId)}`,
        stockCategory: cat,
        itemDoc: inw.item,
        baseUom: inw.baseUom || baseUom,
      });
      applyMovement(row, {
        dateYmd: toYMD(inw.inwardDate),
        fromDate,
        toDate,
        direction: 'IN',
        qty: baseQty,
      });
    }

    // 4. Inter-Farm Transfers
    for (const t of transfers) {
      const itemId = t.item?._id || t.item;
      if (!itemId) continue;
      const qty = Number(t.quantity) || 0;
      const isIncoming = String(t.toFarm?._id || t.toFarm) === String(farmId) && t.status === 'ACCEPTED';
      const isOutgoing =
        String(t.fromFarm?._id || t.fromFarm) === String(farmId) &&
        ['PENDING', 'ACCEPTED'].includes(t.status);

      const row = ensureRegisterRow(rowsMap, {
        key: `ITEM:${String(itemId)}`,
        stockCategory: t.stockCategory,
        itemDoc: t.item,
        baseUom: t.baseUom || 'kg',
      });

      if (isIncoming) {
        applyMovement(row, {
          dateYmd: toYMD(t.actionedAt || t.transferDate || t.createdAt),
          fromDate,
          toDate,
          direction: 'IN',
          qty,
        });
      }
      if (isOutgoing) {
        applyMovement(row, {
          dateYmd: toYMD(t.transferDate || t.createdAt),
          fromDate,
          toDate,
          direction: 'OUT',
          qty,
          targetMeta: {
            kind: 'TRANSFER',
            label: `Trf → ${t.toFarm?.name || 'Farm'}`,
            batchNo: t.transferNumber || '',
          },
        });
      }
    }

    // 5. Feed Production Batches (Raw Material & Feed Medicine consumed in FeedMill)
    for (const batch of productions) {
      const dateYmd = toYMD(batch.productionDate);
      const feedTitle = batch.formulation?.feedName || batch.batchNumber || 'FeedMix';

      for (const ing of batch.ingredientsUsed || []) {
        const ingId = ing.item?._id || ing.item;
        if (!ingId) continue;
        const cat = ing.itemType === 'Feed Medicine' ? 'FEED_MEDICINE' : 'RAW_MATERIAL';
        const ingRow = ensureRegisterRow(rowsMap, {
          key: `ITEM:${String(ingId)}`,
          stockCategory: cat,
          itemDoc: ing.item,
          baseUom: ing.baseUom || 'kg',
        });
        applyMovement(ingRow, {
          dateYmd,
          fromDate,
          toDate,
          direction: 'OUT',
          qty: Number(ing.usedQty) || 0,
          targetMeta: {
            kind: 'FEED',
            label: feedTitle,
            batchNo: batch.batchNumber || '',
          },
        });
      }
    }

    // 6. Account for APPROVED audit adjustments on or after `toDate` so Book Closing & Opening stay exact
    for (const aud of approvedAudits) {
      for (const it of aud.items || []) {
        const row = rowsMap.get(it.key);
        if (row) {
          row.auditDeltaFromAndAfter += Number(it.approvedDelta) || 0;
        }
      }
    }

    const auditMap = new Map();
    if (currentDateAudit?.items) {
      for (const a of currentDateAudit.items) {
        auditMap.set(a.key, a.physicalQuantity);
      }
    }

    const categoryRank = { FEED_MEDICINE: 0, RAW_MATERIAL: 1 };
    let items = Array.from(rowsMap.values())
      .filter((r) => ['FEED_MEDICINE', 'RAW_MATERIAL'].includes(r.stockCategory))
      .map((r) => {
        const closingQty = roundQty(r.nowQty - r.inAfter + r.outAfter - r.auditDeltaFromAndAfter);
        const receivedQty = roundQty(r.inPeriod);
        const issuedQty = roundQty(r.outPeriod);
        const openingQty = roundQty(closingQty - receivedQty + issuedQty);
        const subTotalQty = roundQty(openingQty + receivedQty);

        const effectivePackSize =
          r.stockCategory === 'FEED_MEDICINE' && r.packUom === r.baseUom ? r.packSize : 1;

        const opening = splitPacksAndLoose(openingQty, effectivePackSize);
        const received = splitPacksAndLoose(receivedQty, effectivePackSize);
        const issuedSplit = splitPacksAndLoose(issuedQty, effectivePackSize);
        const closing = splitPacksAndLoose(closingQty, effectivePackSize);

        const savedPhysical = auditMap.has(r.key) ? auditMap.get(r.key) : null;

        const targetList = Array.from(r.issuedTargets.values());
        const targetSummary =
          targetList.length > 0
            ? targetList
                .map((t) =>
                  t.batchNo ? `${t.label} (${t.batchNo}: ${t.qty} ${r.baseUom})` : `${t.label} (${t.qty} ${r.baseUom})`
                )
                .join(', ')
            : '-';

        return {
          _id: r.key,
          key: r.key,
          itemId: r.itemId,
          stockCategory: r.stockCategory,
          name: r.name,
          code: r.code,
          packagingType: r.packagingType,
          packSize: effectivePackSize,
          unit: r.baseUom,
          opening,
          received,
          subTotal: { total: subTotalQty },
          issued: {
            shedNo: targetSummary,
            targets: targetList,
            packs: issuedSplit.packs,
            loose: issuedSplit.loose,
            total: issuedQty,
          },
          closing,
          physical: savedPhysical,
        };
      })
      .filter(
        (it) =>
          it.opening.total !== 0 ||
          it.received.total !== 0 ||
          it.issued.total !== 0 ||
          it.closing.total !== 0 ||
          it.physical !== null
      );

    if (categoryFilter && categoryFilter !== 'All') {
      items = items.filter((it) => it.stockCategory === categoryFilter);
    }

    items.sort((a, b) => {
      const rankDiff = (categoryRank[a.stockCategory] ?? 9) - (categoryRank[b.stockCategory] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    const normalizedAuditStatus =
      currentDateAudit?.status === 'SUBMITTED'
        ? 'PENDING_APPROVAL'
        : currentDateAudit?.status || 'NOT_AUDITED';

    return res.json({
      success: true,
      date: toDate,
      fromDate,
      toDate,
      auditStatus: normalizedAuditStatus,
      auditMeta: currentDateAudit
        ? {
            _id: currentDateAudit._id,
            submittedByName: currentDateAudit.submittedByName || '',
            submittedAt: currentDateAudit.submittedAt,
            approvedByName: currentDateAudit.approvedByName || '',
            approvedAt: currentDateAudit.approvedAt,
            rejectionReason: currentDateAudit.rejectionReason || '',
          }
        : null,
      items,
    });
  } catch (err) {
    console.error('Error building feed stock register:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

/**
 * POST /api/feed-med-raw/inward/register/audit
 * Step 1: Any authorized user saves/submits physical stock counts (status: PENDING_APPROVAL).
 * Does NOT alter FarmStock until Admin/Developer approves.
 */
export async function saveFeedStockAudit(req, res) {
  try {
    const { farm, date, items = [] } = req.body;
    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    const cleanDate = toYMD(date) || IST_DATE_FMT.format(new Date());

    const existing = await FeedStockAudit.findOne({ farm: farmId, date: cleanDate });
    if (existing?.status === 'APPROVED') {
      return res.status(400).json({
        success: false,
        message: `Audit for ${cleanDate} is already approved and locked.`,
      });
    }

    const cleanItems = (Array.isArray(items) ? items : [])
      .filter((it) => ['RAW_MATERIAL', 'FEED_MEDICINE'].includes(it.stockCategory))
      .map((it) => {
        const hasPhys = it.physicalQuantity !== null && it.physicalQuantity !== undefined && it.physicalQuantity !== '';
        const physicalVal = hasPhys ? Math.max(0, Number(it.physicalQuantity) || 0) : null;
        const closingVal = Number(it.closingQuantity) || 0;
        const diff = hasPhys ? roundQty(physicalVal - closingVal) : 0;
        const rawKey = String(it.key || it._id || '');
        const itemId =
          it.itemId && mongoose.Types.ObjectId.isValid(it.itemId)
            ? it.itemId
            : rawKey.startsWith('ITEM:') && mongoose.Types.ObjectId.isValid(rawKey.slice(5))
              ? rawKey.slice(5)
              : null;

        return {
          key: rawKey,
          itemId,
          stockCategory: it.stockCategory || 'RAW_MATERIAL',
          name: String(it.name || ''),
          packSize: Number(it.packSize) || 1,
          unit: String(it.unit || 'kg'),
          openingQuantity: Number(it.openingQuantity) || 0,
          receivedQuantity: Number(it.receivedQuantity) || 0,
          issuedQuantity: Number(it.issuedQuantity) || 0,
          closingQuantity: closingVal,
          physicalQuantity: physicalVal,
          difference: diff,
          approvedDelta: 0,
        };
      });

    const saved = await FeedStockAudit.findOneAndUpdate(
      { farm: farmId, date: cleanDate },
      {
        $set: {
          farm: farmId,
          date: cleanDate,
          status: 'PENDING_APPROVAL',
          items: cleanItems,
          submittedBy: req.user?._id || null,
          submittedByName: req.user?.name || req.user?.email || '',
          submittedAt: new Date(),
          approvedBy: null,
          approvedByName: '',
          approvedAt: null,
          rejectionReason: '',
        },
      },
      { upsert: true, new: true }
    ).lean();

    return res.json({
      success: true,
      message: `Physical audit for ${cleanDate} saved and sent for Admin approval.`,
      audit: saved,
    });
  } catch (err) {
    console.error('Error saving feed stock audit:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

/**
 * POST /api/feed-med-raw/inward/register/audit/approve
 * Step 2: Admin/Developer ONLY approves saved physical audit -> updates FarmStock & FeedStockInward batches.
 */
export async function approveFeedStockAudit(req, res) {
  try {
    if (!['admin', 'developer'].includes(req.user?.role)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin or Developer can approve physical audit and update stock.',
      });
    }

    const { farm, date } = req.body;
    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    const cleanDate = toYMD(date) || IST_DATE_FMT.format(new Date());

    const audit = await FeedStockAudit.findOne({ farm: farmId, date: cleanDate });
    if (!audit) {
      return res.status(404).json({
        success: false,
        message: `No saved physical audit found for ${cleanDate}. Save audit first.`,
      });
    }
    if (audit.status === 'APPROVED') {
      return res.status(400).json({
        success: false,
        message: `Audit for ${cleanDate} is already approved.`,
      });
    }
    if (!['PENDING_APPROVAL', 'SUBMITTED'].includes(audit.status)) {
      return res.status(400).json({
        success: false,
        message: `Only pending audits can be approved (current status: ${audit.status}).`,
      });
    }

    // Clean out any legacy FINISHED_FEED lines from pre-filter audits before saving
    audit.items = (audit.items || []).filter((l) =>
      ['RAW_MATERIAL', 'FEED_MEDICINE'].includes(l.stockCategory)
    );

    let adjustedCount = 0;

    for (const line of audit.items) {
      if (line.physicalQuantity === null || line.physicalQuantity === undefined) {
        line.approvedDelta = 0;
        continue;
      }

      const itemId =
        line.itemId ||
        (String(line.key || '').startsWith('ITEM:') && mongoose.Types.ObjectId.isValid(line.key.slice(5))
          ? line.key.slice(5)
          : null);
      if (!itemId) continue;

      const delta = roundQty(Number(line.physicalQuantity) - Number(line.closingQuantity || 0));
      if (Math.abs(delta) < 0.0005) {
        line.approvedDelta = 0;
        continue;
      }

      const stock = await FarmStock.findOne({
        farm: farmId,
        item: itemId,
        stockCategory: line.stockCategory,
      });

      let appliedDelta = delta;
      if (stock) {
        const nextQty = Math.max(0, roundQty((Number(stock.currentQty) || 0) + delta));
        appliedDelta = roundQty(nextQty - (Number(stock.currentQty) || 0));
        stock.currentQty = nextQty;
        stock.lastUpdatedBy = req.user._id;
        await stock.save();
      } else if (delta > 0) {
        await FarmStock.create({
          farm: farmId,
          stockCategory: line.stockCategory,
          item: itemId,
          baseUom: line.unit || 'kg',
          currentQty: roundQty(delta),
          lastUpdatedBy: req.user._id,
        });
      }

      // Sync FEFO FeedStockInward batches (`baseQty` only, preserving original `quantity` for historical inward ledger)
      if (line.stockCategory === 'FEED_MEDICINE' && Math.abs(appliedDelta) >= 0.0005) {
        if (appliedDelta < 0) {
          let toDeduct = Math.abs(appliedDelta);
          const batches = await FeedStockInward.find({
            farm: farmId,
            item: itemId,
            status: 'ACTIVE',
            itemType: 'Feed Medicine',
            baseQty: { $gt: 0 },
          }).sort({ expiryDate: 1, inwardDate: 1 });

          for (const b of batches) {
            if (toDeduct <= 0.0005) break;
            const avail = Number(b.baseQty) || 0;
            const take = Math.min(avail, toDeduct);
            b.baseQty = roundQty(avail - take);
            toDeduct = roundQty(toDeduct - take);
            await b.save();
          }
        } else {
          const latestBatch = await FeedStockInward.findOne({
            farm: farmId,
            item: itemId,
            status: 'ACTIVE',
            itemType: 'Feed Medicine',
          }).sort({ expiryDate: -1, createdAt: -1 });
          if (latestBatch) {
            latestBatch.baseQty = roundQty((Number(latestBatch.baseQty) || 0) + appliedDelta);
            await latestBatch.save();
          }
        }
      }

      line.approvedDelta = appliedDelta;
      if (Math.abs(appliedDelta) >= 0.0005) {
        adjustedCount += 1;
      }
    }

    audit.status = 'APPROVED';
    audit.approvedBy = req.user._id;
    audit.approvedByName = req.user?.name || req.user?.email || '';
    audit.approvedAt = new Date();
    await audit.save();

    return res.json({
      success: true,
      message: `Physical audit approved for ${cleanDate}. Live stock updated for ${adjustedCount} item(s).`,
      audit,
    });
  } catch (err) {
    console.error('Error approving feed stock audit:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

/**
 * POST /api/feed-med-raw/inward/register/audit/reject
 * Admin/Developer ONLY declines a pending physical audit (stock remains unchanged).
 */
export async function rejectFeedStockAudit(req, res) {
  try {
    if (!['admin', 'developer'].includes(req.user?.role)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin or Developer can decline physical audits.',
      });
    }

    const { farm, date, reason = '' } = req.body;
    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    const cleanDate = toYMD(date) || IST_DATE_FMT.format(new Date());

    const audit = await FeedStockAudit.findOne({ farm: farmId, date: cleanDate });
    if (!audit) {
      return res.status(404).json({ success: false, message: 'Audit record not found.' });
    }
    if (audit.status === 'APPROVED') {
      return res.status(400).json({ success: false, message: 'Approved audit cannot be declined.' });
    }

    // Clean out any legacy FINISHED_FEED lines from pre-filter audits before saving
    audit.items = (audit.items || []).filter((l) =>
      ['RAW_MATERIAL', 'FEED_MEDICINE'].includes(l.stockCategory)
    );
    audit.status = 'REJECTED';
    audit.rejectionReason = String(reason || '').trim();
    audit.approvedBy = req.user._id;
    audit.approvedByName = req.user?.name || req.user?.email || '';
    audit.approvedAt = new Date();
    await audit.save();

    return res.json({
      success: true,
      message: `Physical audit for ${cleanDate} declined. Live stock unchanged.`,
      audit,
    });
  } catch (err) {
    console.error('Error declining feed stock audit:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

/**
 * DELETE /api/feed-med-raw/inward/register/audit?farm=...&date=YYYY-MM-DD
 * Clears a physical audit draft (or, for Admin/Developer, resets an approved audit & reverses its approvedDelta).
 */
export async function clearFeedStockAudit(req, res) {
  try {
    const farmId = await resolveFarmId(req.query.farm || req.body?.farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    const cleanDate = toYMD(req.query.date || req.body?.date) || IST_DATE_FMT.format(new Date());

    const existing = await FeedStockAudit.findOne({ farm: farmId, date: cleanDate });
    if (!existing) {
      return res.json({ success: true, message: 'Already cleared.' });
    }

    const isAdminOrDev = ['admin', 'developer'].includes(req.user?.role);
    if (existing.status === 'APPROVED') {
      if (!isAdminOrDev) {
        return res.status(403).json({
          success: false,
          message: 'Only Admin or Developer can reset an approved audit.',
        });
      }

      // Reverse any approvedDelta that was applied to FarmStock & FeedStockInward batches
      for (const line of existing.items || []) {
        const appliedDelta = roundQty(line.approvedDelta);
        if (Math.abs(appliedDelta) < 0.0005) continue;

        const itemId =
          line.itemId ||
          (String(line.key || '').startsWith('ITEM:') && mongoose.Types.ObjectId.isValid(line.key.slice(5))
            ? line.key.slice(5)
            : null);
        if (!itemId) continue;

        const stock = await FarmStock.findOne({
          farm: farmId,
          item: itemId,
          stockCategory: line.stockCategory,
        });
        if (stock) {
          stock.currentQty = Math.max(0, roundQty((Number(stock.currentQty) || 0) - appliedDelta));
          stock.lastUpdatedBy = req.user._id;
          await stock.save();
        }

        if (line.stockCategory === 'FEED_MEDICINE') {
          const reverseDelta = -appliedDelta;
          if (reverseDelta < 0) {
            let toDeduct = Math.abs(reverseDelta);
            const batches = await FeedStockInward.find({
              farm: farmId,
              item: itemId,
              status: 'ACTIVE',
              itemType: 'Feed Medicine',
              baseQty: { $gt: 0 },
            }).sort({ expiryDate: 1, inwardDate: 1 });
            for (const b of batches) {
              if (toDeduct <= 0.0005) break;
              const avail = Number(b.baseQty) || 0;
              const take = Math.min(avail, toDeduct);
              b.baseQty = roundQty(avail - take);
              toDeduct = roundQty(toDeduct - take);
              await b.save();
            }
          } else {
            const latestBatch = await FeedStockInward.findOne({
              farm: farmId,
              item: itemId,
              status: 'ACTIVE',
              itemType: 'Feed Medicine',
            }).sort({ expiryDate: -1, createdAt: -1 });
            if (latestBatch) {
              latestBatch.baseQty = roundQty((Number(latestBatch.baseQty) || 0) + reverseDelta);
              await latestBatch.save();
            }
          }
        }
      }
    }

    await FeedStockAudit.deleteOne({ _id: existing._id });
    return res.json({
      success: true,
      message:
        existing.status === 'APPROVED'
          ? `Reset approved audit for ${cleanDate} and cleared physical counts.`
          : `Cleared saved physical draft for ${cleanDate}.`,
    });
  } catch (err) {
    console.error('Error clearing feed stock audit:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

/**
 * GET /api/feed-med-raw/inward/register/audit/pending
 * Lists pending physical stock audits for the upper Requests inbox & badge.
 */
export async function getPendingFeedStockAudits(req, res) {
  try {
    const filter = { status: { $in: ['PENDING_APPROVAL', 'SUBMITTED'] } };
    if (req.query.farm && mongoose.Types.ObjectId.isValid(req.query.farm)) {
      filter.farm = req.query.farm;
    }

    const audits = await FeedStockAudit.find(filter)
      .populate('farm', 'name code')
      .sort({ submittedAt: -1, updatedAt: -1 })
      .lean();

    const normalized = audits.map((a) => {
      const cleanItems = (a.items || []).filter((l) =>
        ['RAW_MATERIAL', 'FEED_MEDICINE'].includes(l.stockCategory)
      );
      return {
        ...a,
        status: 'PENDING_APPROVAL',
        items: cleanItems,
      };
    });

    return res.json({ success: true, audits: normalized });
  } catch (err) {
    console.error('Error fetching pending feed stock audits:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}
