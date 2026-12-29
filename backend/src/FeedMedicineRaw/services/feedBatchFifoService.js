import FeedProductionBatch from '../models/FeedProductionBatch.js';
import FarmStock from '../models/FarmStock.js';

function roundKg(v) {
  return Number((Number(v) || 0).toFixed(3));
}

/**
 * Ensures every COMPLETED FeedProductionBatch for a farm (+ optional formulation)
 * has a concrete `remainingQtyKg` synced cleanly with `FarmStock.currentQty`
 * (FIFO assumption: newest batches hold remaining balance, oldest become 0 first).
 */
export async function ensureBatchesInitialized(farmId, formulationId = null) {
  const batchFilter = {
    farm: farmId,
    status: 'COMPLETED',
    ...(formulationId ? { formulation: formulationId } : {}),
  };

  const uninitializedCount = await FeedProductionBatch.countDocuments({
    ...batchFilter,
    remainingQtyKg: null,
  });
  if (uninitializedCount === 0) return;

  const [batches, stocks] = await Promise.all([
    FeedProductionBatch.find(batchFilter)
      .sort({ productionDate: -1, createdAt: -1 }) // Newest first to hold remaining balance
      .select('_id formulation totalProducedKg remainingQtyKg')
      .lean(),
    FarmStock.find({
      farm: farmId,
      stockCategory: 'FINISHED_FEED',
      ...(formulationId ? { formulation: formulationId } : {}),
    })
      .select('formulation currentQty')
      .lean(),
  ]);

  const stockMap = new Map(
    stocks.map((s) => [String(s.formulation), roundKg(Math.max(0, Number(s.currentQty) || 0))])
  );

  // Group batches by formulation
  const byForm = new Map();
  for (const b of batches) {
    const fId = String(b.formulation);
    if (!byForm.has(fId)) byForm.set(fId, []);
    byForm.get(fId).push(b);
  }

  const bulkOps = [];
  for (const [fId, list] of byForm.entries()) {
    const hasMissing = list.some((b) => b.remainingQtyKg === undefined || b.remainingQtyKg === null);
    if (!hasMissing) continue;

    let poolLeft = stockMap.get(fId) ?? 0;
    for (const b of list) {
      const cap = roundKg(b.totalProducedKg);
      const rem = roundKg(Math.min(cap, Math.max(0, poolLeft)));
      poolLeft = roundKg(Math.max(0, poolLeft - rem));
      bulkOps.push({
        updateOne: {
          filter: { _id: b._id },
          update: { $set: { remainingQtyKg: rem } },
        },
      });
    }
  }

  if (bulkOps.length > 0) {
    await FeedProductionBatch.bulkWrite(bulkOps);
  }
}

/**
 * Syncs `remainingQtyKg` across a formulation's COMPLETED batches whenever an admin
 * manually adjusts FarmStock.currentQty for FINISHED_FEED.
 */
export async function syncBatchesToFarmQty(farmId, formulationId, targetQty) {
  await ensureBatchesInitialized(farmId, formulationId);

  const batches = await FeedProductionBatch.find({
    farm: farmId,
    formulation: formulationId,
    status: 'COMPLETED',
  })
    .sort({ productionDate: -1, createdAt: -1 })
    .select('_id totalProducedKg')
    .lean();

  if (batches.length === 0) return;

  let poolLeft = roundKg(Math.max(0, Number(targetQty) || 0));
  const bulkOps = [];
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i];
    const cap = roundKg(b.totalProducedKg);
    const rem = roundKg(Math.min(cap, Math.max(0, poolLeft)));
    poolLeft = roundKg(Math.max(0, poolLeft - rem));
    bulkOps.push({
      updateOne: {
        filter: { _id: b._id },
        update: { $set: { remainingQtyKg: rem } },
      },
    });
  }

  if (bulkOps.length > 0) {
    await FeedProductionBatch.bulkWrite(bulkOps);
  }
}

/**
 * Deducts `qtyKg` FIFO from live COMPLETED batches of `(farmId, formulationId)`.
 * Returns [{ productionBatch, batchNumber, deductedQtyKg }].
 */
export async function allocateFeedBatchesFIFO({ farmId, formulationId, qtyKg }) {
  const neededInitial = roundKg(qtyKg);
  if (neededInitial <= 0 || !formulationId) return [];

  await ensureBatchesInitialized(farmId, formulationId);

  const liveBatches = await FeedProductionBatch.find({
    farm: farmId,
    formulation: formulationId,
    status: 'COMPLETED',
    remainingQtyKg: { $gt: 0 },
  })
    .sort({ productionDate: 1, createdAt: 1 })
    .select('_id batchNumber remainingQtyKg')
    .lean();

  const allocations = [];
  let remainingNeed = neededInitial;

  for (const batch of liveBatches) {
    if (remainingNeed <= 0.0001) break;
    const avail = roundKg(batch.remainingQtyKg);
    if (avail <= 0) continue;

    const take = roundKg(Math.min(avail, remainingNeed));
    const updated = await FeedProductionBatch.findOneAndUpdate(
      { _id: batch._id, remainingQtyKg: { $gte: take } },
      { $inc: { remainingQtyKg: -take } },
      { new: true }
    );
    if (!updated) continue;

    allocations.push({
      productionBatch: batch._id,
      batchNumber: batch.batchNumber,
      deductedQtyKg: take,
    });
    remainingNeed = roundKg(remainingNeed - take);
  }

  return allocations;
}

/**
 * Restores batch `remainingQtyKg` when an entry is edited or cancelled.
 * Uses exact `allocations` if present, otherwise restores newest-first up to `totalProducedKg`.
 */
export async function restoreFeedBatches({ farmId, formulationId, allocations = [], fallbackQtyKg = 0 }) {
  if (Array.isArray(allocations) && allocations.length > 0) {
    for (const alloc of allocations) {
      if (!alloc?.productionBatch || !(Number(alloc.deductedQtyKg) > 0)) continue;
      await FeedProductionBatch.findByIdAndUpdate(alloc.productionBatch, {
        $inc: { remainingQtyKg: roundKg(alloc.deductedQtyKg) },
      });
    }
    return;
  }

  const restoreNeed = roundKg(fallbackQtyKg);
  if (restoreNeed <= 0 || !formulationId) return;

  await ensureBatchesInitialized(farmId, formulationId);

  const batches = await FeedProductionBatch.find({
    farm: farmId,
    formulation: formulationId,
    status: 'COMPLETED',
  })
    .sort({ productionDate: -1, createdAt: -1 })
    .select('_id totalProducedKg remainingQtyKg')
    .lean();

  let left = restoreNeed;
  for (const b of batches) {
    if (left <= 0.0001) break;
    const cap = roundKg(b.totalProducedKg);
    const cur = roundKg(b.remainingQtyKg ?? 0);
    const room = roundKg(Math.max(0, cap - cur));
    if (room <= 0) continue;
    const add = roundKg(Math.min(room, left));
    await FeedProductionBatch.findByIdAndUpdate(b._id, {
      $inc: { remainingQtyKg: add },
    });
    left = roundKg(left - add);
  }
}
