import mongoose from 'mongoose';
import FeedStockInward from '../models/FeedStockInward.js';
import FarmStock from '../models/FarmStock.js';
import FeedMedRawMaster from '../models/FeedMedRawMaster.js';
import FeedProductionBatch from '../models/FeedProductionBatch.js';
import FeedStockTransfer from '../models/FeedStockTransfer.js';
import Firm from '../../models/Firm.js';
import { toBaseQuantity } from '../services/stockUnitService.js';

function roundQty(val) {
  return Number(Number(val || 0).toFixed(4));
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getOriginalBaseQty(inward) {
  if (!inward) return 0;
  return toBaseQuantity(inward.quantity || 0, inward.uom || inward.baseUom || 'kg').baseQty;
}

/**
 * GET /api/feed-med-raw/inward/trace?q=...&inwardId=...&itemId=...&farm=...
 * Reverse batch & item traceability for Feed Medicine (batch-level) and Raw Material (item-level).
 */
export async function getFeedItemTraceability(req, res) {
  try {
    const rawQuery = String(req.query.q || '').trim();
    const cleanQuery = rawQuery.replace(/^#+/, '').trim();
    const { inwardId, itemId, farm } = req.query;

    if (!cleanQuery && !inwardId && !itemId) {
      return res.status(400).json({ message: 'Search query (item name or batch number) is required.' });
    }

    const validFarmId = farm && mongoose.isValidObjectId(farm) ? farm : null;

    let targetInward = null;
    let targetItem = null;
    let targetFarmId = validFarmId;

    const populateInward = (query) =>
      query
        .populate('item', 'code name itemType category aliasName companyName uom packagingType packSize')
        .populate('supplier', 'code name contactPerson mobile')
        .populate('farm', 'name code')
        .populate('createdBy', 'name email role')
        .lean();

    // 1. Direct lookup by inwardId (e.g. clicking a related batch pill)
    if (inwardId && mongoose.isValidObjectId(inwardId)) {
      targetInward = await populateInward(
        FeedStockInward.findOne({ _id: inwardId, status: 'ACTIVE' })
      );
      if (targetInward) {
        targetItem = targetInward.item;
        targetFarmId = targetInward.farm?._id || targetInward.farm;
      }
    }

    // 2. Direct lookup by itemId (e.g. switching items)
    if (!targetInward && itemId && mongoose.isValidObjectId(itemId)) {
      targetItem = await FeedMedRawMaster.findById(itemId).lean();
      if (targetItem && targetItem.itemType === 'Feed Medicine') {
        const medFilter = {
          item: targetItem._id,
          status: 'ACTIVE',
          itemType: 'Feed Medicine',
          ...(validFarmId ? { farm: validFarmId } : {}),
        };
        targetInward = await populateInward(
          FeedStockInward.findOne(medFilter).sort({ baseQty: -1, expiryDate: 1, createdAt: -1 })
        );
        if (!targetInward && validFarmId) {
          targetInward = await populateInward(
            FeedStockInward.findOne({
              item: targetItem._id,
              status: 'ACTIVE',
              itemType: 'Feed Medicine',
            }).sort({ baseQty: -1, expiryDate: 1, createdAt: -1 })
          );
        }
        if (targetInward) {
          targetFarmId = targetInward.farm?._id || targetInward.farm;
        }
      }
    }

    // 3. Search by Batch Number or Inward Number first (exact then partial, farm then cross-farm)
    if (!targetInward && !targetItem && cleanQuery) {
      const upper = cleanQuery.toUpperCase();
      const regex = new RegExp(escapeRegex(cleanQuery), 'i');

      const findBatchByQuery = async (extraFilter = {}) => {
        const exact = await populateInward(
          FeedStockInward.findOne({
            status: 'ACTIVE',
            $or: [
              { batchNumber: { $in: [cleanQuery, upper, rawQuery] } },
              { inwardNumber: { $in: [upper] } },
            ],
            ...extraFilter,
          }).sort({ baseQty: -1, createdAt: -1 })
        );
        if (exact) return exact;

        return await populateInward(
          FeedStockInward.findOne({
            status: 'ACTIVE',
            $or: [{ batchNumber: regex }, { inwardNumber: regex }],
            ...extraFilter,
          }).sort({ baseQty: -1, expiryDate: 1, createdAt: -1 })
        );
      };

      targetInward = await findBatchByQuery(validFarmId ? { farm: validFarmId } : {});
      if (!targetInward && validFarmId) {
        targetInward = await findBatchByQuery({});
      }

      if (targetInward) {
        targetItem = targetInward.item;
        targetFarmId = targetInward.farm?._id || targetInward.farm;
      }
    }

    // 4. Search by Master Item Name / Alias / Code (supports both Feed Medicine and Raw Material)
    if (!targetInward && !targetItem && cleanQuery) {
      const regex = new RegExp(escapeRegex(cleanQuery), 'i');
      const isPureNumber = /^\d+$/.test(cleanQuery);
      const itemOr = [{ name: regex }, { aliasName: regex }];
      if (!isPureNumber) itemOr.push({ code: regex });

      const matchedItems = await FeedMedRawMaster.find({ $or: itemOr })
        .sort({ isActive: -1, name: 1 })
        .lean();

      if (matchedItems.length > 0) {
        // Prefer Feed Medicine with an active batch if found, otherwise pick top match
        for (const candidate of matchedItems) {
          if (candidate.itemType === 'Feed Medicine') {
            const foundInw =
              (validFarmId &&
                (await populateInward(
                  FeedStockInward.findOne({
                    item: candidate._id,
                    farm: validFarmId,
                    status: 'ACTIVE',
                    itemType: 'Feed Medicine',
                  }).sort({ baseQty: -1, expiryDate: 1, createdAt: -1 })
                ))) ||
              (await populateInward(
                FeedStockInward.findOne({
                  item: candidate._id,
                  status: 'ACTIVE',
                  itemType: 'Feed Medicine',
                }).sort({ baseQty: -1, expiryDate: 1, createdAt: -1 })
              ));
            if (foundInw) {
              targetInward = foundInw;
              targetItem = foundInw.item;
              targetFarmId = foundInw.farm?._id || foundInw.farm;
              break;
            }
          }
        }

        if (!targetItem) {
          targetItem = matchedItems[0];
        }
      }
    }

    if (!targetInward && !targetItem) {
      return res.status(404).json({
        message: `No Feed Medicine, Raw Material, or Batch history found for "${rawQuery || cleanQuery}".`,
      });
    }

    // Ensure farm is resolved for Raw Material or unbatched items
    if (!targetFarmId) {
      const firstFirm = await Firm.findOne({}).select('_id name code').lean();
      targetFarmId = firstFirm?._id || null;
    }

    const itemIdObj = targetItem._id || targetItem;

    // CASE A: Feed Medicine Batch Traceability (matches General Medicine Batch Trace)
    if (targetInward && targetInward.itemType === 'Feed Medicine') {
      const bFarmId = targetInward.farm?._id || targetInward.farm;

      const [relatedRaw, productionsRaw, transfersOut, incomingTransfer, farmStock] =
        await Promise.all([
          FeedStockInward.find({
            item: itemIdObj,
            farm: bFarmId,
            status: 'ACTIVE',
            itemType: 'Feed Medicine',
          })
            .populate('farm', 'name code')
            .sort({ createdAt: -1 })
            .lean(),
          FeedProductionBatch.find({
            farm: bFarmId,
            status: 'ACTIVE',
            'ingredientsUsed.batchAllocations.inwardId': targetInward._id,
          })
            .sort({ productionDate: -1, createdAt: -1 })
            .lean(),
          FeedStockTransfer.find({
            sourceInward: targetInward._id,
          })
            .populate('fromFarm', 'name code')
            .populate('toFarm', 'name code')
            .sort({ createdAt: -1 })
            .lean(),
          FeedStockTransfer.findOne({
            destinationInward: targetInward._id,
            status: 'ACCEPTED',
          })
            .populate('fromFarm', 'name code')
            .lean(),
          FarmStock.findOne({ farm: bFarmId, item: itemIdObj }).lean(),
        ]);

      const feedBreakdown = {};
      const productionEvents = [];
      let usedInProductionQty = 0;

      for (const prod of productionsRaw) {
        let batchDeducted = 0;
        for (const ing of prod.ingredientsUsed || []) {
          if (String(ing.item) !== String(itemIdObj)) continue;
          for (const alloc of ing.batchAllocations || []) {
            if (String(alloc.inwardId) === String(targetInward._id)) {
              batchDeducted += Number(alloc.deductedQty) || 0;
            }
          }
        }
        batchDeducted = roundQty(batchDeducted);
        if (batchDeducted > 0) {
          usedInProductionQty = roundQty(usedInProductionQty + batchDeducted);
          const feedLabel = prod.feedName || prod.feedType || 'Feed Mill';
          feedBreakdown[feedLabel] = roundQty((feedBreakdown[feedLabel] || 0) + batchDeducted);
          productionEvents.push({
            _id: prod._id,
            batchNumber: prod.batchNumber,
            productionDate: prod.productionDate,
            feedName: prod.feedName,
            feedType: prod.feedType,
            actualFeedKg: prod.actualFeedKg,
            operatorName: prod.operatorName || 'Mill Operator',
            deductedQty: batchDeducted,
            baseUom: targetInward.baseUom || 'kg',
            createdAt: prod.createdAt,
          });
        }
      }

      const transferredOutQty = roundQty(
        transfersOut
          .filter((t) => t.status === 'ACCEPTED')
          .reduce((sum, t) => sum + (Number(t.quantity) || 0), 0)
      );
      const onHoldQty = roundQty(
        transfersOut
          .filter((t) => t.status === 'PENDING')
          .reduce((sum, t) => sum + (Number(t.quantity) || 0), 0)
      );

      const initialQty = getOriginalBaseQty(targetInward);
      const availableQty = roundQty(targetInward.baseQty);

      const relatedBatches = relatedRaw.map((rb) => ({
        _id: rb._id,
        inwardNumber: rb.inwardNumber,
        batchNumber: rb.batchNumber || rb.inwardNumber,
        expiryDate: rb.expiryDate || '',
        availableQty: roundQty(rb.baseQty),
        initialQty: getOriginalBaseQty(rb),
        baseUom: rb.baseUom || 'kg',
        status: Number(rb.baseQty) > 0 ? 'ACTIVE' : 'DEPLETED',
        farm: rb.farm,
        createdAt: rb.createdAt,
      }));

      return res.json({
        mode: 'BATCH',
        batch: {
          _id: targetInward._id,
          inwardNumber: targetInward.inwardNumber,
          inwardDate: targetInward.inwardDate,
          createdAt: targetInward.createdAt,
          batchNumber: targetInward.batchNumber || targetInward.inwardNumber,
          expiryDate: targetInward.expiryDate || '',
          receiverName: targetInward.receiverName || targetInward.createdBy?.name || 'Farm Store',
          farm: targetInward.farm,
          item: targetInward.item,
          supplier: targetInward.supplier,
          initialQty,
          availableQty,
          farmTotalQty: roundQty(farmStock?.currentQty),
          baseUom: targetInward.baseUom || 'kg',
          usedInProductionQty,
          transferredOutQty,
          onHoldQty,
          feedBreakdown,
          incomingTransfer: incomingTransfer
            ? {
                transferNumber: incomingTransfer.transferNumber,
                fromFarmName: incomingTransfer.fromFarm?.name || 'Other Farm',
                requestedByName: incomingTransfer.requestedByName,
                actionedByName: incomingTransfer.actionedByName,
              }
            : null,
        },
        relatedBatches,
        timeline: {
          inwards: [
            {
              _id: targetInward._id,
              inwardNumber: targetInward.inwardNumber,
              inwardDate: targetInward.inwardDate,
              createdAt: targetInward.createdAt,
              qty: initialQty,
              baseUom: targetInward.baseUom || 'kg',
              supplierName:
                incomingTransfer
                  ? `Transfer from ${incomingTransfer.fromFarm?.name || 'Other Farm'}`
                  : targetInward.supplier?.name || 'Direct Farm Purchase',
              receiverName: targetInward.receiverName || targetInward.createdBy?.name || 'Not recorded',
            },
          ],
          productions: productionEvents,
          transfersOut,
        },
      });
    }

    // CASE B: Raw Material / Farm-Level Item Traceability
    const farmDoc = targetFarmId ? await Firm.findById(targetFarmId).select('name code').lean() : null;
    const farmMatch = targetFarmId ? { farm: targetFarmId } : {};

    const [inwards, productionsRaw, transfersAll, farmStock] = await Promise.all([
      FeedStockInward.find({
        item: itemIdObj,
        status: 'ACTIVE',
        ...farmMatch,
      })
        .populate('supplier', 'name code mobile')
        .populate('createdBy', 'name')
        .sort({ inwardDate: -1, createdAt: -1 })
        .limit(100)
        .lean(),
      FeedProductionBatch.find({
        status: 'ACTIVE',
        ...farmMatch,
        'ingredientsUsed.item': itemIdObj,
      })
        .sort({ productionDate: -1, createdAt: -1 })
        .limit(150)
        .lean(),
      FeedStockTransfer.find({
        item: itemIdObj,
        ...(targetFarmId
          ? { $or: [{ fromFarm: targetFarmId }, { toFarm: targetFarmId }] }
          : {}),
      })
        .populate('fromFarm', 'name code')
        .populate('toFarm', 'name code')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      targetFarmId
        ? FarmStock.findOne({ farm: targetFarmId, item: itemIdObj }).lean()
        : Promise.resolve(null),
    ]);

    const baseUom =
      farmStock?.baseUom ||
      (['ltr', 'ml'].includes(String(targetItem.uom).toLowerCase()) ? 'ltr' : 'kg');

    const inwardEvents = inwards.map((inw) => ({
      _id: inw._id,
      inwardNumber: inw.inwardNumber,
      inwardDate: inw.inwardDate,
      createdAt: inw.createdAt,
      qty: getOriginalBaseQty(inw),
      baseUom: inw.baseUom || baseUom,
      supplierName: inw.supplier?.name || 'Direct Farm Purchase',
      receiverName: inw.receiverName || inw.createdBy?.name || 'Not recorded',
    }));

    const feedBreakdown = {};
    const productionEvents = [];
    let totalUsedQty = 0;

    for (const prod of productionsRaw) {
      let itemUsed = 0;
      for (const ing of prod.ingredientsUsed || []) {
        if (String(ing.item) === String(itemIdObj)) {
          itemUsed += Number(ing.usedQty) || 0;
        }
      }
      itemUsed = roundQty(itemUsed);
      if (itemUsed > 0) {
        totalUsedQty = roundQty(totalUsedQty + itemUsed);
        const feedLabel = prod.feedName || prod.feedType || 'Feed Mill';
        feedBreakdown[feedLabel] = roundQty((feedBreakdown[feedLabel] || 0) + itemUsed);
        productionEvents.push({
          _id: prod._id,
          batchNumber: prod.batchNumber,
          productionDate: prod.productionDate,
          feedName: prod.feedName,
          feedType: prod.feedType,
          actualFeedKg: prod.actualFeedKg,
          operatorName: prod.operatorName || 'Mill Operator',
          deductedQty: itemUsed,
          baseUom,
          createdAt: prod.createdAt,
        });
      }
    }

    const transfersIn = transfersAll.filter(
      (t) => targetFarmId && String(t.toFarm?._id || t.toFarm) === String(targetFarmId) && t.status === 'ACCEPTED'
    );
    const transfersOut = transfersAll.filter(
      (t) => !targetFarmId || String(t.fromFarm?._id || t.fromFarm) === String(targetFarmId)
    );

    const totalInwardQty = roundQty(inwardEvents.reduce((s, i) => s + i.qty, 0));
    const totalTransferInQty = roundQty(transfersIn.reduce((s, t) => s + (Number(t.quantity) || 0), 0));
    const totalTransferOutQty = roundQty(
      transfersOut
        .filter((t) => t.status === 'ACCEPTED')
        .reduce((s, t) => s + (Number(t.quantity) || 0), 0)
    );
    const onHoldQty = roundQty(
      transfersOut
        .filter((t) => t.status === 'PENDING')
        .reduce((s, t) => s + (Number(t.quantity) || 0), 0)
    );

    const latestSupplier = inwards.find((i) => i.supplier?.name)?.supplier || null;

    return res.json({
      mode: 'RAW_MATERIAL',
      summary: {
        item: targetItem,
        farm: farmDoc,
        baseUom,
        supplier: latestSupplier,
        totalReceivedQty: roundQty(totalInwardQty + totalTransferInQty),
        usedInProductionQty: totalUsedQty,
        transferredOutQty: totalTransferOutQty,
        onHoldQty,
        availableQty: roundQty(farmStock?.currentQty ?? 0),
        feedBreakdown,
      },
      timeline: {
        inwards: inwardEvents,
        transfersIn,
        productions: productionEvents,
        transfersOut,
      },
    });
  } catch (err) {
    console.error('getFeedItemTraceability error:', err);
    return res.status(500).json({ message: 'Failed to trace item history.' });
  }
}
