import FeedStockInward from '../models/FeedStockInward.js';

/**
 * Converts a quantity from item/entry UOM into base UOM ('kg' or 'ltr').
 */
export function toBaseQuantity(quantity, uom = 'kg') {
  const qty = Number(quantity) || 0;
  const normalized = String(uom || 'kg').toLowerCase().trim();

  switch (normalized) {
    case 'ton':
      return { baseQty: Number((qty * 1000).toFixed(3)), baseUom: 'kg' };
    case 'gm':
      return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'kg' };
    case 'kg':
      return { baseQty: Number(qty.toFixed(3)), baseUom: 'kg' };
    case 'ml':
      return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'ltr' };
    case 'ltr':
      return { baseQty: Number(qty.toFixed(3)), baseUom: 'ltr' };
    default:
      return { baseQty: Number(qty.toFixed(3)), baseUom: 'kg' };
  }
}

/**
 * Generates next sequential Inward Number: INW-0001, INW-0002, ...
 */
export async function getNextInwardNumber() {
  const last = await FeedStockInward.findOne({ inwardNumber: /^INW-\d+$/ })
    .sort({ createdAt: -1 })
    .select('inwardNumber')
    .lean();

  if (!last?.inwardNumber) return 'INW-0001';

  const lastNum = parseInt(last.inwardNumber.replace('INW-', ''), 10);
  const nextNum = (Number.isNaN(lastNum) ? 0 : lastNum) + 1;
  return `INW-${String(nextNum).padStart(4, '0')}`;
}