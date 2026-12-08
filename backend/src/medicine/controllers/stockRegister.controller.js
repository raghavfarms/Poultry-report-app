import mongoose from 'mongoose';
import MedicineMaster from '../models/MedicineMaster.js';
import MedicineBatch from '../models/MedicineBatch.js';
import MedicineIssue from '../models/MedicineIssue.js';
import MedicineReceipt from '../models/MedicineReceipt.js';
import MedicineTransfer from '../models/MedicineTransfer.js';
import MedicineTransaction from '../models/MedicineTransaction.js';
import MedicineStockAudit from '../models/MedicineStockAudit.js';
import Firm from '../../models/Firm.js';
import { getPermittedFirmsForModule } from '../../utils/userFirms.js';
import { badRequest, forbiddenError } from '../../utils/http.js';
import { notifyApprovers, notifyUsers, clearRequestNotifications } from '../../services/pushNotification.service.js';

/**
 * Accurately calculate full packs and remaining loose quantity.
 * Supports fractional pack sizes (e.g. 0.5 Kg box, 0.25 L bottle) as well as integer pack sizes.
 */
function calcPacksAndLoose(qty, packSize) {
  const size = Number(packSize) > 0 ? Number(packSize) : 1;
  const q = Number(qty) || 0;
  if (size <= 0) {
    return { packs: q, loose: 0 };
  }
  const exactPacks = q / size;
  const rounded = Math.round(exactPacks);
  if (Math.abs(exactPacks - rounded) < 0.0001) {
    return { packs: rounded, loose: 0 };
  }
  const packs = Math.floor(exactPacks + 0.00001);
  const loose = Number(Math.max(0, q - packs * size).toFixed(3));
  return { packs, loose };
}


/**
 * Safely resolves a farm parameter to an ObjectId.
 */
async function resolveFarmId(farmQuery) {
  if (!farmQuery) return null;
  const trimmed = String(farmQuery).trim();
  if (mongoose.Types.ObjectId.isValid(trimmed) && String(new mongoose.Types.ObjectId(trimmed)) === trimmed) {
    return new mongoose.Types.ObjectId(trimmed);
  }

  const firm = await Firm.findOne({
    $or: [
      { name: new RegExp(`^${trimmed}$`, 'i') },
      { name: new RegExp(`^${trimmed}`, 'i') },
      { code: trimmed.toUpperCase() },
    ],
  })
    .select('_id')
    .lean();

  if (firm) {
    return firm._id;
  }

  return new mongoose.Types.ObjectId();
}

/**
 * Resolves effective farm filter for current user session.
 */
async function resolveUserFarmScope(req, farmQuery) {
  const isAdmin = ['admin', 'developer'].includes(req.user?.role);
  let allowedFirms = [];

  if (!isAdmin && req.user) {
    const permitted = getPermittedFirmsForModule(req.user, 'medicine');
    if (permitted !== null) {
      allowedFirms = permitted.map((id) => new mongoose.Types.ObjectId(id));
    } else if (Array.isArray(req.user.firms) && req.user.firms.length > 0) {
      allowedFirms = req.user.firms.map((f) => new mongoose.Types.ObjectId(f._id || f));
    } else if (req.user.firm) {
      allowedFirms = [new mongoose.Types.ObjectId(req.user.firm._id || req.user.firm)];
    }
  }

  if (farmQuery) {
    const requestedId = await resolveFarmId(farmQuery);
    if (!isAdmin) {
      if (allowedFirms.length === 0) {
        return { farm: new mongoose.Types.ObjectId() };
      }
      const isAllowed = requestedId && allowedFirms.some((f) => f.toString() === requestedId?.toString());
      if (isAllowed) {
        return { farm: requestedId };
      }
      return allowedFirms.length === 1 ? { farm: allowedFirms[0] } : { farm: { $in: allowedFirms } };
    }
    if (requestedId) return { farm: requestedId };
  }

  if (!isAdmin) {
    if (allowedFirms.length === 0) {
      return { farm: new mongoose.Types.ObjectId() };
    }
    return allowedFirms.length === 1 ? { farm: allowedFirms[0] } : { farm: { $in: allowedFirms } };
  }

  return {};
}

/**
 * Check if a farm ObjectId matches the resolved farmFilter ({ farm: id } or { farm: { $in: [...] } } or {}).
 */
function matchesFarmScope(farmId, farmFilter) {
  if (!farmFilter || !farmFilter.farm) return true;
  const target = farmId?._id ? farmId._id.toString() : farmId?.toString();
  if (!target) return false;
  if (farmFilter.farm.$in) {
    return farmFilter.farm.$in.map((id) => id.toString()).includes(target);
  }
  return farmFilter.farm.toString() === target;
}

/**
 * GET /api/medicine/reports/stock-register
 * Query params: farm, date (YYYY-MM-DD, defaults to today)
 */
export async function getStockRegister(req, res) {
  const { farm, date } = req.query;
  const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(String(date).trim())
    ? String(date).trim()
    : new Date().toISOString().slice(0, 10);

  const farmFilter = await resolveUserFarmScope(req, farm);
  const resolvedFarmId = farmFilter.farm;

  // 1. Fetch all active catalog medicines sorted alphabetically
  const medicines = await MedicineMaster.find({ active: true }).sort({ name: 1 }).lean();

  // 2. Target day boundaries
  const startOfDay = new Date(`${targetDate}T00:00:00.000Z`);
  const endOfDay = new Date(`${targetDate}T23:59:59.999Z`);

  // 3. Inward receipts verified on targetDate
  const receiptMatch = {
    ...farmFilter,
    status: 'STORE_ACCEPTED',
    $or: [
      { verifiedAt: { $gte: startOfDay, $lte: endOfDay } },
      { verifiedAt: null, createdAt: { $gte: startOfDay, $lte: endOfDay } },
    ],
  };
  const receipts = await MedicineReceipt.find(receiptMatch).lean();
  const receiptMap = {};
  for (const r of receipts) {
    const medId = r.medicine?.toString();
    if (!medId) continue;
    const qty = Number(r.storeAcceptedQuantity || r.receivedQuantity) || 0;
    receiptMap[medId] = (receiptMap[medId] || 0) + qty;
  }

  // 4. Outward consumption issues on targetDate
  const issueMatch = {
    ...farmFilter,
    issueDate: targetDate,
  };
  const issues = await MedicineIssue.find(issueMatch).lean();
  const issueMap = {};
  for (const iss of issues) {
    const medId = iss.medicine?.toString();
    if (!medId) continue;
    const qty = Number(iss.issuedQuantity) || 0;
    const shedName = iss.shed?.trim() || iss.destinationType || 'Shed';
    if (!issueMap[medId]) {
      issueMap[medId] = { total: 0, sheds: new Set() };
    }
    issueMap[medId].total += qty;
    if (shedName) issueMap[medId].sheds.add(shedName);
  }

  // 4b. Accepted Inter-Farm Transfers on targetDate
  const transferDateFilter = {
    status: 'ACCEPTED',
    $or: [
      { actionedAt: { $gte: startOfDay, $lte: endOfDay } },
      { actionedAt: null, createdAt: { $gte: startOfDay, $lte: endOfDay } },
    ],
  };
  if (farmFilter.farm) {
    transferDateFilter.$and = [
      {
        $or: [
          { fromFarm: farmFilter.farm },
          { toFarm: farmFilter.farm },
        ],
      },
    ];
  }
  const dayTransfers = await MedicineTransfer.find(transferDateFilter)
    .populate('fromFarm', 'name')
    .populate('toFarm', 'name')
    .lean();

  for (const tr of dayTransfers) {
    const medId = tr.medicine?.toString();
    if (!medId) continue;
    const qty = Number(tr.quantity) || 0;
    if (qty <= 0) continue;

    // Inward transfer adds to Received
    if (matchesFarmScope(tr.toFarm, farmFilter)) {
      receiptMap[medId] = (receiptMap[medId] || 0) + qty;
    }
    // Outward transfer adds to Issued with destination label
    if (matchesFarmScope(tr.fromFarm, farmFilter)) {
      if (!issueMap[medId]) {
        issueMap[medId] = { total: 0, sheds: new Set() };
      }
      issueMap[medId].total += qty;
      issueMap[medId].sheds.add(`Transfer → ${tr.toFarm?.name || 'Other Farm'}`);
    }
  }

  // 5. Live available stock in batches
  const batches = await MedicineBatch.find({
    ...farmFilter,
    status: { $in: ['AVAILABLE', 'EXPIRED'] },
  }).lean();
  const currentStockMap = {};
  for (const b of batches) {
    const medId = b.medicine?.toString();
    if (!medId) continue;
    currentStockMap[medId] = (currentStockMap[medId] || 0) + (Number(b.quantityAvailable) || 0);
  }

  // 6. Check if target date is in the past
  const todayStr = new Date().toISOString().slice(0, 10);
  const isToday = targetDate >= todayStr;

  const futureAdjustments = {};
  if (!isToday) {
    const afterStart = new Date(`${targetDate}T23:59:59.999Z`);
    const futureIssues = await MedicineIssue.find({
      ...farmFilter,
      issueDate: { $gt: targetDate },
    })
      .select('medicine issuedQuantity')
      .lean();

    const futureReceipts = await MedicineReceipt.find({
      ...farmFilter,
      status: 'STORE_ACCEPTED',
      $or: [
        { verifiedAt: { $gt: afterStart } },
        { verifiedAt: null, createdAt: { $gt: afterStart } },
      ],
    })
      .select('medicine storeAcceptedQuantity receivedQuantity')
      .lean();

    for (const fi of futureIssues) {
      const mid = fi.medicine?.toString();
      if (!mid) continue;
      if (!futureAdjustments[mid]) futureAdjustments[mid] = { inward: 0, outward: 0 };
      futureAdjustments[mid].outward += Number(fi.issuedQuantity) || 0;
    }
    for (const fr of futureReceipts) {
      const mid = fr.medicine?.toString();
      if (!mid) continue;
      if (!futureAdjustments[mid]) futureAdjustments[mid] = { inward: 0, outward: 0 };
      futureAdjustments[mid].inward += Number(fr.storeAcceptedQuantity || fr.receivedQuantity) || 0;
    }

    const futureTransferFilter = {
      status: 'ACCEPTED',
      $or: [
        { actionedAt: { $gt: afterStart } },
        { actionedAt: null, createdAt: { $gt: afterStart } },
      ],
    };
    if (farmFilter.farm) {
      futureTransferFilter.$and = [
        {
          $or: [
            { fromFarm: farmFilter.farm },
            { toFarm: farmFilter.farm },
          ],
        },
      ];
    }
    const futureTransfers = await MedicineTransfer.find(futureTransferFilter)
      .select('medicine fromFarm toFarm quantity')
      .lean();

    for (const ft of futureTransfers) {
      const mid = ft.medicine?.toString();
      if (!mid) continue;
      const qty = Number(ft.quantity) || 0;
      if (qty <= 0) continue;
      if (!futureAdjustments[mid]) futureAdjustments[mid] = { inward: 0, outward: 0 };
      if (matchesFarmScope(ft.toFarm, farmFilter)) {
        futureAdjustments[mid].inward += qty;
      }
      if (matchesFarmScope(ft.fromFarm, farmFilter)) {
        futureAdjustments[mid].outward += qty;
      }
    }
  }

  // 7. Fetch existing physical stock audit for this farm and targetDate
  let existingAudit = null;
  if (resolvedFarmId && mongoose.Types.ObjectId.isValid(resolvedFarmId)) {
    existingAudit = await MedicineStockAudit.findOne({
      farm: resolvedFarmId,
      date: targetDate,
    }).lean();
  }

  const auditItemMap = {};
  if (existingAudit && Array.isArray(existingAudit.items)) {
    for (const it of existingAudit.items) {
      if (it.medicine) {
        auditItemMap[it.medicine.toString()] = it;
      }
    }
  }

  // 8. Compile stock register rows
  const registerItems = [];
  for (const med of medicines) {
    const medId = med._id.toString();
    const packSize = Number(med.packSize) > 0 ? Number(med.packSize) : 1;
    const packagingType = med.packagingType || 'Bottle';
    const unit = med.unit || '';

    const recdQty = Number((receiptMap[medId] || 0).toFixed(3));
    const issData = issueMap[medId] || { total: 0, sheds: new Set() };
    const issuedQty = Number(issData.total.toFixed(3));
    const shedNo = Array.from(issData.sheds).join(', ') || '-';

    let clgQty = 0;
    const liveStock = currentStockMap[medId] || 0;
    if (isToday) {
      clgQty = liveStock;
    } else {
      const fut = futureAdjustments[medId] || { inward: 0, outward: 0 };
      clgQty = Math.max(0, liveStock + fut.outward - fut.inward);
    }
    clgQty = Number(clgQty.toFixed(3));

    // Closing = Opening + Received - Issued => Opening = Closing - Received + Issued
    let opgQty = Math.max(0, clgQty - recdQty + issuedQty);
    opgQty = Number(opgQty.toFixed(3));
    const subTotalQty = Number((opgQty + recdQty).toFixed(3));

    const { packs: opgPacks, loose: opgLoose } = calcPacksAndLoose(opgQty, packSize);
    const { packs: recdPacks, loose: recdLoose } = calcPacksAndLoose(recdQty, packSize);
    const { packs: issPacks, loose: issLoose } = calcPacksAndLoose(issuedQty, packSize);
    const { packs: clgPacks, loose: clgLoose } = calcPacksAndLoose(clgQty, packSize);

    const savedItem = auditItemMap[medId];
    const physicalQty =
      savedItem !== undefined && savedItem.physicalQuantity !== null && savedItem.physicalQuantity !== undefined
        ? Number(savedItem.physicalQuantity)
        : null;
    const difference = physicalQty !== null ? Number((physicalQty - clgQty).toFixed(3)) : null;

    // Only show medicines that are in stock, in loose, or had movements today
    const hasStockOrActivity =
      clgQty > 0 ||
      opgQty > 0 ||
      recdQty > 0 ||
      issuedQty > 0 ||
      physicalQty !== null;

    if (!hasStockOrActivity) {
      continue;
    }

    registerItems.push({
      _id: med._id,
      code: med.code,
      name: med.name,
      aliasName: med.aliasName || '',
      category: med.category || '',
      packagingType,
      packSize,
      unit,
      opening: {
        packs: opgPacks,
        loose: opgLoose,
        total: opgQty,
      },
      received: {
        packs: recdPacks,
        loose: recdLoose,
        total: recdQty,
      },
      subTotal: {
        total: subTotalQty,
      },
      issued: {
        shedNo,
        packs: issPacks,
        loose: issLoose,
        total: issuedQty,
      },
      closing: {
        packs: clgPacks,
        loose: clgLoose,
        total: clgQty,
      },
      physical: physicalQty,
      difference,
      remarks: savedItem?.remarks || '',
    });
  }

  // Sort items: medicines with movement (recdQty > 0 || issuedQty > 0) on top, then alphabetical
  registerItems.sort((a, b) => {
    const aMovement = (Number(a.received?.total) || 0) > 0 || (Number(a.issued?.total) || 0) > 0;
    const bMovement = (Number(b.received?.total) || 0) > 0 || (Number(b.issued?.total) || 0) > 0;
    if (aMovement && !bMovement) return -1;
    if (!aMovement && bMovement) return 1;
    return (a.name || '').localeCompare(b.name || '');
  });

  res.json({
    success: true,
    date: targetDate,
    farm: resolvedFarmId || farm || null,
    auditStatus: existingAudit ? existingAudit.status : 'NOT_AUDITED',
    auditNotes: existingAudit?.notes || '',
    auditedByName: existingAudit?.auditedByName || '',
    approvedByName: existingAudit?.approvedByName || '',
    approvedAt: existingAudit?.approvedAt || null,
    rejectionReason: existingAudit?.rejectionReason || '',
    updatedAt: existingAudit?.updatedAt || null,
    items: registerItems,
  });
}

/**
 * POST /api/medicine/reports/stock-register/audit
 * Incharge submits physical audit for Admin approval (does NOT mutate live stock yet).
 * Body: { farm, date, items, notes }
 */
export async function saveStockAudit(req, res) {
  const { farm, date, items, notes } = req.body;
  if (!farm || !date) {
    throw badRequest('Farm and date are required to submit stock audit');
  }

  const farmId = await resolveFarmId(farm);
  if (!farmId) {
    throw badRequest('Invalid farm identifier');
  }

  const targetDate = String(date).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    throw badRequest('Date must be in YYYY-MM-DD format');
  }

  // Enforce single submission for non-admin accounts: once submitted, only admin/developer can re-submit
  const isAdminUser = ['admin', 'developer'].includes(req.user?.role);
  const existingAudit = await MedicineStockAudit.findOne({ farm: farmId, date: targetDate }).lean();
  if (existingAudit && !isAdminUser) {
    throw forbiddenError('Physical audit has already been submitted for this date. Only Admin can re-submit or modify it.');
  }

  const auditItems = Array.isArray(items)
    ? items
        .filter((it) => {
          const raw = it.physical !== undefined ? it.physical : it.physicalQuantity;
          return raw !== null && raw !== undefined && raw !== '';
        })
        .map((it) => {
          const raw = it.physical !== undefined ? it.physical : it.physicalQuantity;
          const pQty = Number(raw);
          const cQty = Number(it.closing?.total ?? it.closingQuantity) || 0;
          return {
            medicine: it.medicine || it._id,
            medicineName: it.name || it.medicineName || '',
            packSize: Number(it.packSize) || 1,
            unit: it.unit || '',
            openingQuantity: Number(it.opening?.total ?? it.openingQuantity) || 0,
            receivedQuantity: Number(it.received?.total ?? it.receivedQuantity) || 0,
            issuedQuantity: Number(it.issued?.total ?? it.issuedQuantity) || 0,
            closingQuantity: cQty,
            physicalQuantity: pQty,
            difference: Number((pQty - cQty).toFixed(3)),
            remarks: it.remarks || '',
          };
        })
    : [];

  if (auditItems.length === 0) {
    throw badRequest('Please enter physical count for at least one medicine before submitting.');
  }

  const audit = await MedicineStockAudit.findOneAndUpdate(
    { farm: farmId, date: targetDate },
    {
      farm: farmId,
      date: targetDate,
      auditedBy: req.user?._id || null,
      auditedByName: req.user?.name || req.user?.username || 'Supervisor',
      status: 'PENDING_APPROVAL',
      submittedAt: new Date(),
      approvedBy: null,
      approvedByName: '',
      approvedAt: null,
      rejectionReason: '',
      items: auditItems,
      notes: notes || '',
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  const firmDoc = await Firm.findById(farmId).select('name').lean();
  notifyApprovers({
    module: 'medicine',
    firmId,
    excludeUserId: req.user?._id,
    title: 'Physical Stock Audit Request',
    body: `${audit.auditedByName} submitted physical stock audit (${auditItems.length} item${auditItems.length === 1 ? '' : 's'}) for ${firmDoc?.name || 'Farm'} (${targetDate}).`,
    type: 'REQUEST',
    url: '/reports/medicine?openApprovals=1',
    referenceModel: 'MedicineStockAudit',
    referenceId: audit._id,
    createdBy: req.user?._id,
    createdByName: audit.auditedByName,
    tag: `stock-audit-${audit._id}`,
  }).catch(() => {});

  res.json({
    success: true,
    message: 'Physical stock audit submitted to Admin for approval.',
    audit,
  });
}

/**
 * GET /api/medicine/reports/stock-register/audits/pending
 * Lists pending physical stock audits awaiting Admin approval.
 */
export async function getPendingAudits(req, res) {
  const { farm } = req.query;
  const query = { status: 'PENDING_APPROVAL' };
  if (farm) {
    const farmId = await resolveFarmId(farm);
    if (farmId) query.farm = farmId;
  }

  const audits = await MedicineStockAudit.find(query)
    .populate('farm', 'name code')
    .sort({ submittedAt: -1, updatedAt: -1 })
    .lean();

  res.json({
    success: true,
    count: audits.length,
    audits,
  });
}

/**
 * PATCH /api/medicine/reports/stock-register/audits/:id/approve
 * Admin approves physical audit and updates live MedicineBatch stock to match physical values.
 */
export async function approveStockAudit(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw badRequest('Invalid audit ID');
  }

  const audit = await MedicineStockAudit.findById(id);
  if (!audit) {
    throw badRequest('Stock audit request not found');
  }
  if (audit.status !== 'PENDING_APPROVAL') {
    throw badRequest(`Cannot approve audit with status: ${audit.status}`);
  }

  const adjustedItems = [];
  const pendingBatchOps = [];
  const pendingTxDocs = [];

  for (const item of audit.items) {
    const targetPhysical = Number(item.physicalQuantity);
    if (isNaN(targetPhysical) || targetPhysical < 0) continue;

    // Fetch all batches for this medicine at this farm sorted by expiryDate (FEFO)
    const batches = await MedicineBatch.find({
      farm: audit.farm,
      medicine: item.medicine,
    }).sort({ expiryDate: 1, createdAt: 1 });

    const currentLiveStock = Number(
      batches.reduce((sum, b) => sum + (Number(b.quantityAvailable) || 0), 0).toFixed(3)
    );
    const delta = Number((targetPhysical - currentLiveStock).toFixed(3));

    if (Math.abs(delta) < 0.001) continue;

    if (delta < 0) {
      // Shortage: deduct from available batches via FEFO
      let remaining = Math.abs(delta);
      for (const b of batches) {
        if (remaining <= 0) break;
        const avail = Number(b.quantityAvailable) || 0;
        if (avail <= 0) continue;

        const take = Number(Math.min(avail, remaining).toFixed(3));
        const prevSnap = {
          quantityAvailable: b.quantityAvailable,
          auditAdjustmentQuantity: b.auditAdjustmentQuantity || 0,
          status: b.status,
        };

        b.quantityAvailable = Number(Math.max(0, avail - take).toFixed(3));
        b.auditAdjustmentQuantity = Number(((b.auditAdjustmentQuantity || 0) - take).toFixed(3));
        if (b.quantityAvailable === 0 && (b.quantityOnHold || 0) === 0 && b.status !== 'EXPIRED') {
          b.status = 'DEPLETED';
        }

        const txDoc = new MedicineTransaction({
          transactionType: 'ADJUSTMENT_OUT',
          medicine: item.medicine,
          batch: b._id,
          batchNumber: b.batchNumber,
          farm: audit.farm,
          quantity: take,
          balanceAfter: b.quantityAvailable,
          unit: item.unit || b.unit || 'Units',
          referenceModel: 'MedicineStockAudit',
          referenceId: audit._id,
          performedBy: req.user._id,
          remarks: `Physical Audit Approved (${audit.date}) by ${req.user?.name || 'Admin'}`,
        });
        await txDoc.validate();

        pendingBatchOps.push({ batch: b, prevSnap });
        pendingTxDocs.push(txDoc);
        remaining = Number((remaining - take).toFixed(3));
      }
      adjustedItems.push({ medicine: item.medicineName, delta });
    } else {
      // Excess: add to latest non-expired batch (or latest batch)
      const todayStr = new Date().toISOString().slice(0, 10);
      const targetBatch =
        [...batches].reverse().find((b) => b.status !== 'EXPIRED' && (!b.expiryDate || b.expiryDate >= todayStr)) ||
        batches[batches.length - 1];

      if (targetBatch) {
        const prevSnap = {
          quantityAvailable: targetBatch.quantityAvailable,
          auditAdjustmentQuantity: targetBatch.auditAdjustmentQuantity || 0,
          status: targetBatch.status,
        };

        targetBatch.quantityAvailable = Number(((targetBatch.quantityAvailable || 0) + delta).toFixed(3));
        targetBatch.auditAdjustmentQuantity = Number(((targetBatch.auditAdjustmentQuantity || 0) + delta).toFixed(3));
        if (targetBatch.status === 'DEPLETED' && targetBatch.quantityAvailable > 0) {
          targetBatch.status = 'AVAILABLE';
        }

        const txDoc = new MedicineTransaction({
          transactionType: 'ADJUSTMENT_IN',
          medicine: item.medicine,
          batch: targetBatch._id,
          batchNumber: targetBatch.batchNumber,
          farm: audit.farm,
          quantity: delta,
          balanceAfter: targetBatch.quantityAvailable,
          unit: item.unit || targetBatch.unit || 'Units',
          referenceModel: 'MedicineStockAudit',
          referenceId: audit._id,
          performedBy: req.user._id,
          remarks: `Physical Audit Approved (${audit.date}) by ${req.user?.name || 'Admin'}`,
        });
        await txDoc.validate();

        pendingBatchOps.push({ batch: targetBatch, prevSnap });
        pendingTxDocs.push(txDoc);
        adjustedItems.push({ medicine: item.medicineName, delta });
      }
    }
  }

  // Commit all batch updates and transactions; roll back batches if any write fails
  const savedBatches = [];
  try {
    for (const op of pendingBatchOps) {
      await op.batch.save();
      savedBatches.push(op);
    }
    if (pendingTxDocs.length > 0) {
      await MedicineTransaction.insertMany(pendingTxDocs);
    }

    audit.status = 'APPROVED';
    audit.approvedBy = req.user?._id || null;
    audit.approvedByName = req.user?.name || req.user?.username || 'Admin';
    audit.approvedAt = new Date();
    await audit.save();
  } catch (err) {
    for (const op of savedBatches) {
      op.batch.quantityAvailable = op.prevSnap.quantityAvailable;
      op.batch.auditAdjustmentQuantity = op.prevSnap.auditAdjustmentQuantity;
      op.batch.status = op.prevSnap.status;
      await op.batch.save().catch(() => {});
    }
    throw err;
  }

  clearRequestNotifications({
    referenceModel: 'MedicineStockAudit',
    referenceId: audit._id,
  }).catch(() => {});

  if (audit.auditedBy) {
    notifyUsers({
      userIds: [audit.auditedBy],
      title: 'Physical Stock Audit Approved',
      body: `Your physical stock audit (${audit.date}) was approved by ${audit.approvedByName}. ${adjustedItems.length} item(s) updated.`,
      module: 'medicine',
      type: 'APPROVED',
      url: '/reports/medicine',
      referenceModel: 'MedicineStockAudit',
      referenceId: audit._id,
      createdBy: req.user?._id,
      createdByName: audit.approvedByName,
      tag: `stock-audit-res-${audit._id}`,
    }).catch(() => {});
  }

  res.json({
    success: true,
    message: `Audit approved. ${adjustedItems.length} medicine(s) stock updated to match physical count.`,
    audit,
    adjustedCount: adjustedItems.length,
  });
}

/**
 * PATCH /api/medicine/reports/stock-register/audits/:id/reject
 * Admin rejects physical audit without changing live stock.
 */
export async function rejectStockAudit(req, res) {
  const { id } = req.params;
  const { reason = '' } = req.body || {};
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw badRequest('Invalid audit ID');
  }

  const audit = await MedicineStockAudit.findById(id);
  if (!audit) {
    throw badRequest('Stock audit request not found');
  }
  if (audit.status !== 'PENDING_APPROVAL') {
    throw badRequest(`Cannot reject audit with status: ${audit.status}`);
  }

  audit.status = 'REJECTED';
  audit.rejectionReason = String(reason || '').trim() || 'Rejected by Admin';
  audit.approvedBy = req.user?._id || null;
  audit.approvedByName = req.user?.name || req.user?.username || 'Admin';
  audit.approvedAt = new Date();
  await audit.save();

  clearRequestNotifications({
    referenceModel: 'MedicineStockAudit',
    referenceId: audit._id,
  }).catch(() => {});

  if (audit.auditedBy) {
    notifyUsers({
      userIds: [audit.auditedBy],
      title: 'Physical Stock Audit Rejected',
      body: `Your physical stock audit (${audit.date}) was rejected by ${audit.approvedByName}: ${audit.rejectionReason}`,
      module: 'medicine',
      type: 'REJECTED',
      url: '/reports/medicine',
      referenceModel: 'MedicineStockAudit',
      referenceId: audit._id,
      createdBy: req.user?._id,
      createdByName: audit.approvedByName,
      tag: `stock-audit-res-${audit._id}`,
    }).catch(() => {});
  }

  res.json({
    success: true,
    message: 'Physical stock audit rejected. Live stock was not modified.',
    audit,
  });
}

