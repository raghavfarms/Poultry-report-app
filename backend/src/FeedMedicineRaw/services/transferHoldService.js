import FeedStockTransfer from '../models/FeedStockTransfer.js';

function roundQty(val) {
  return Number(Number(val || 0).toFixed(4));
}

/**
 * Aggregates quantities currently held by PENDING inter-farm transfers that have not
 * deducted FarmStock / FeedStockInward yet (`stockHeldWithoutDeduction: true`).
 */
export async function getPendingTransferHolds(farmId) {
  if (!farmId) {
    return { holdByItem: new Map(), holdByInward: new Map() };
  }

  const pendingTransfers = await FeedStockTransfer.find({
    fromFarm: farmId,
    status: 'PENDING',
    stockHeldWithoutDeduction: true,
  })
    .select('item sourceInward quantity stockCategory')
    .lean();

  const holdByItem = new Map();
  const holdByInward = new Map();

  for (const t of pendingTransfers) {
    const qty = roundQty(t.quantity);
    if (qty <= 0) continue;
    const itemKey = String(t.item);
    holdByItem.set(itemKey, roundQty((holdByItem.get(itemKey) || 0) + qty));
    if (t.sourceInward) {
      const inwKey = String(t.sourceInward);
      holdByInward.set(inwKey, roundQty((holdByInward.get(inwKey) || 0) + qty));
    }
  }

  return { holdByItem, holdByInward };
}
