import mongoose from 'mongoose';
import FeedStockInward from '../models/FeedStockInward.js';
import FarmStock from '../models/FarmStock.js';
import FeedMedRawMaster from '../models/FeedMedRawMaster.js';
import FeedProductionBatch from '../models/FeedProductionBatch.js';
import FeedFormulation from '../models/FeedFormulation.js';
import DailyFlockShedEntry from '../models/DailyFlockShedEntry.js';
import FeedStockTransfer from '../models/FeedStockTransfer.js';
import Firm from '../../models/Firm.js';
import { toBaseQuantity } from '../services/stockUnitService.js';
import { ensureBatchesInitialized } from '../services/feedBatchFifoService.js';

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
    const { inwardId, itemId, productionBatchId, formulationId, farm } = req.query;

    if (!cleanQuery && !inwardId && !itemId && !productionBatchId && !formulationId) {
      return res.status(400).json({ message: 'Search query (item, feed, or batch number) is required.' });
    }

    const validFarmId = farm && mongoose.isValidObjectId(farm) ? farm : null;

    let targetInward = null;
    let targetItem = null;
    let targetProdBatch = null;
    let targetFarmId = validFarmId;

    const populateProdBatch = (query) =>
      query
        .populate('farm', 'name code')
        .populate('formulation', 'bomNumber feedName feedType flockName targetBatchSize')
        .populate('createdBy', 'name email role')
        .lean();

    const populateInward = (query) =>
      query
        .populate('item', 'code name itemType category aliasName companyName uom packagingType packSize')
        .populate('supplier', 'code name contactPerson mobile')
        .populate('farm', 'name code')
        .populate('createdBy', 'name email role')
        .lean();

    // 0A. Direct lookup by productionBatchId (Prepared Feed Batch Trace)
    if (productionBatchId && mongoose.isValidObjectId(productionBatchId)) {
      targetProdBatch = await populateProdBatch(
        FeedProductionBatch.findOne({ _id: productionBatchId, status: 'COMPLETED' })
      );
      if (targetProdBatch) {
        targetFarmId = targetProdBatch.farm?._id || targetProdBatch.farm;
      }
    }

    // 0B. Direct lookup by formulationId (Prepared Feed Formulation Trace -> oldest active or latest batch)
    if (!targetProdBatch && formulationId && mongoose.isValidObjectId(formulationId)) {
      if (validFarmId) {
        await ensureBatchesInitialized(validFarmId, formulationId);
      }
      const pFilter = {
        formulation: formulationId,
        status: 'COMPLETED',
        ...(validFarmId ? { farm: validFarmId } : {}),
      };
      targetProdBatch =
        (await populateProdBatch(
          FeedProductionBatch.findOne({ ...pFilter, remainingQtyKg: { $gt: 0 } }).sort({
            productionDate: 1,
            createdAt: 1,
          })
        )) ||
        (await populateProdBatch(
          FeedProductionBatch.findOne(pFilter).sort({ productionDate: -1, createdAt: -1 })
        ));
      if (targetProdBatch) {
        targetFarmId = targetProdBatch.farm?._id || targetProdBatch.farm;
      }
    }

    // 1. Direct lookup by inwardId (e.g. clicking a related batch pill)
    if (!targetProdBatch && inwardId && mongoose.isValidObjectId(inwardId)) {
      targetInward = await populateInward(
        FeedStockInward.findOne({ _id: inwardId, status: 'ACTIVE' })
      );
      if (targetInward) {
        targetItem = targetInward.item;
        targetFarmId = targetInward.farm?._id || targetInward.farm;
      }
    }

    // 2. Direct lookup by itemId (e.g. switching items)
    if (!targetProdBatch && !targetInward && itemId && mongoose.isValidObjectId(itemId)) {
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

    // 3. Search by Batch Number or Inward/Production Number first (exact then partial, farm then cross-farm)
    if (!targetProdBatch && !targetInward && !targetItem && cleanQuery) {
      const upper = cleanQuery.toUpperCase();
      const regex = new RegExp(escapeRegex(cleanQuery), 'i');

      const findProdByQuery = async (extraFilter = {}) => {
        const exact = await populateProdBatch(
          FeedProductionBatch.findOne({
            status: 'COMPLETED',
            batchNumber: { $in: [cleanQuery, upper, rawQuery] },
            ...extraFilter,
          }).sort({ productionDate: -1, createdAt: -1 })
        );
        if (exact) return exact;
        if (/^FPB/i.test(cleanQuery)) {
          return await populateProdBatch(
            FeedProductionBatch.findOne({
              status: 'COMPLETED',
              batchNumber: regex,
              ...extraFilter,
            }).sort({ productionDate: -1, createdAt: -1 })
          );
        }
        return null;
      };

      targetProdBatch = await findProdByQuery(validFarmId ? { farm: validFarmId } : {});
      if (!targetProdBatch && validFarmId) {
        targetProdBatch = await findProdByQuery({});
      }
      if (targetProdBatch) {
        targetFarmId = targetProdBatch.farm?._id || targetProdBatch.farm;
      }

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

      if (!targetProdBatch) {
        targetInward = await findBatchByQuery(validFarmId ? { farm: validFarmId } : {});
        if (!targetInward && validFarmId) {
          targetInward = await findBatchByQuery({});
        }
      }

      if (targetInward) {
        targetItem = targetInward.item;
        targetFarmId = targetInward.farm?._id || targetInward.farm;
      }
    }

    // 4. Search by Master Item Name / Alias / Code OR Prepared Feed Formulation Name
    if (!targetProdBatch && !targetInward && !targetItem && cleanQuery) {
      const regex = new RegExp(escapeRegex(cleanQuery), 'i');
      const isPureNumber = /^\d+$/.test(cleanQuery);
      const itemOr = [{ name: regex }, { aliasName: regex }];
      if (!isPureNumber) itemOr.push({ code: regex });

      const matchedItems = await FeedMedRawMaster.find({ $or: itemOr })
        .sort({ isActive: -1, name: 1 })
        .lean();

      if (matchedItems.length > 0) {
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
      } else {
        const matchedFormulations = await FeedFormulation.find({
          $or: [{ feedName: regex }, { bomNumber: regex }],
        })
          .sort({ isActive: -1, feedName: 1 })
          .lean();

        for (const formDoc of matchedFormulations) {
          if (validFarmId) {
            await ensureBatchesInitialized(validFarmId, formDoc._id);
          }
          const foundProd =
            (validFarmId &&
              ((await populateProdBatch(
                FeedProductionBatch.findOne({
                  formulation: formDoc._id,
                  farm: validFarmId,
                  status: 'COMPLETED',
                  remainingQtyKg: { $gt: 0 },
                }).sort({ productionDate: 1, createdAt: 1 })
              )) ||
                (await populateProdBatch(
                  FeedProductionBatch.findOne({
                    formulation: formDoc._id,
                    farm: validFarmId,
                    status: 'COMPLETED',
                  }).sort({ productionDate: -1, createdAt: -1 })
                )))) ||
            (await populateProdBatch(
              FeedProductionBatch.findOne({
                formulation: formDoc._id,
                status: 'COMPLETED',
              }).sort({ productionDate: -1, createdAt: -1 })
            ));
          if (foundProd) {
            targetProdBatch = foundProd;
            targetFarmId = foundProd.farm?._id || foundProd.farm;
            break;
          }
        }
      }
    }

    if (!targetProdBatch && !targetInward && !targetItem) {
      return res.status(404).json({
        message: `No Feed Medicine, Raw Material, Prepared Feed, or Batch history found for "${rawQuery || cleanQuery}".`,
      });
    }

    // CASE 0: PREPARED FEED BATCH TRACEABILITY (Isolated strictly to this FPB batch)
    if (targetProdBatch) {
      const bFarmId = targetProdBatch.farm?._id || targetProdBatch.farm;
      const bFormId = targetProdBatch.formulation?._id || targetProdBatch.formulation || null;

      if (bFormId) {
        await ensureBatchesInitialized(bFarmId, bFormId);
      }

      const [freshBatch, allSiblingBatches, shedEntriesRaw, farmStock] = await Promise.all([
        populateProdBatch(FeedProductionBatch.findById(targetProdBatch._id)),
        bFormId
          ? FeedProductionBatch.find({
              farm: bFarmId,
              formulation: bFormId,
              status: 'COMPLETED',
            })
              .sort({ productionDate: 1, createdAt: 1 })
              .lean()
          : Promise.resolve([targetProdBatch]),
        bFormId
          ? DailyFlockShedEntry.find({
              farm: bFarmId,
              status: 'COMPLETED',
              $or: [
                { 'shedEntries.formulation': bFormId },
                { 'shedEntries.maleFormulation': bFormId },
              ],
            })
              .populate('flock', 'code flockName')
              .sort({ entryDate: 1, createdAt: 1 })
              .lean()
          : Promise.resolve([]),
        bFormId
          ? FarmStock.findOne({
              farm: bFarmId,
              stockCategory: 'FINISHED_FEED',
              formulation: bFormId,
            }).lean()
          : Promise.resolve(null),
      ]);

      const curBatch = freshBatch || targetProdBatch;
      const totalProducedKg = roundQty(curBatch.totalProducedKg);
      const remainingQtyKg = roundQty(curBatch.remainingQtyKg ?? 0);
      const consumedQtyKg = roundQty(Math.max(0, totalProducedKg - remainingQtyKg));

      const batchConsumedBudget = new Map();
      const explicitAllocatedSumByBatch = new Map();

      for (const ent of shedEntriesRaw) {
        for (const line of ent.shedEntries || []) {
          if (String(line.formulation) === String(bFormId)) {
            for (const alloc of line.feedBatchAllocations || []) {
              const id = String(alloc.productionBatch);
              explicitAllocatedSumByBatch.set(
                id,
                roundQty((explicitAllocatedSumByBatch.get(id) || 0) + (Number(alloc.deductedQtyKg) || 0))
              );
            }
          }
          if (String(line.maleFormulation) === String(bFormId)) {
            for (const alloc of line.maleFeedBatchAllocations || []) {
              const id = String(alloc.productionBatch);
              explicitAllocatedSumByBatch.set(
                id,
                roundQty((explicitAllocatedSumByBatch.get(id) || 0) + (Number(alloc.deductedQtyKg) || 0))
              );
            }
          }
        }
      }

      for (const sb of allSiblingBatches) {
        const consumedTotal = roundQty(Math.max(0, (Number(sb.totalProducedKg) || 0) - (Number(sb.remainingQtyKg) || 0)));
        const explicitUsed = explicitAllocatedSumByBatch.get(String(sb._id)) || 0;
        batchConsumedBudget.set(String(sb._id), roundQty(Math.max(0, consumedTotal - explicitUsed)));
      }

      const targetBatchIdStr = String(curBatch._id);
      const shedIssues = [];
      const shedBreakdown = {};

      for (const ent of shedEntriesRaw) {
        const flockLabel = ent.flock?.flockName || ent.flockName || ent.flockCode || 'Flock';
        for (const line of ent.shedEntries || []) {
          const checkSide = (formRef, qtyVal, allocsVal, feedKind) => {
            if (String(formRef) !== String(bFormId) || !(Number(qtyVal) > 0)) return;
            const qty = roundQty(qtyVal);
            let deductedForTarget = 0;
            let isExactAlloc = false;

            if (Array.isArray(allocsVal) && allocsVal.length > 0) {
              for (const alloc of allocsVal) {
                if (String(alloc.productionBatch) === targetBatchIdStr) {
                  deductedForTarget = roundQty(deductedForTarget + (Number(alloc.deductedQtyKg) || 0));
                  isExactAlloc = true;
                }
              }
            } else {
              let need = qty;
              for (const sb of allSiblingBatches) {
                if (need <= 0.0001) break;
                const sbId = String(sb._id);
                const availBudget = batchConsumedBudget.get(sbId) || 0;
                if (availBudget <= 0.0001) continue;
                const take = roundQty(Math.min(availBudget, need));
                batchConsumedBudget.set(sbId, roundQty(availBudget - take));
                need = roundQty(need - take);
                if (sbId === targetBatchIdStr && take > 0) {
                  deductedForTarget = roundQty(deductedForTarget + take);
                }
              }
            }

            if (deductedForTarget > 0) {
              const shedDisplay = `${flockLabel} · ${line.shedName || 'Shed'}`;
              shedBreakdown[shedDisplay] = roundQty((shedBreakdown[shedDisplay] || 0) + deductedForTarget);
              shedIssues.push({
                _id: `${ent._id}-${line.shedName}-${feedKind}`,
                entryId: ent._id,
                entryNumber: ent.entryNumber,
                entryDate: ent.entryDate,
                createdAt: ent.createdAt,
                flockName: flockLabel,
                shedName: line.shedName || 'Shed',
                feedKind,
                qtyKg: deductedForTarget,
                entryLineTotalKg: qty,
                liveBirdsAfter: Number(line.liveBirdsAfter) || 0,
                avgFeedPerBirdGm:
                  feedKind === 'Male Feed'
                    ? Number(line.maleAvgGm) || Number(line.avgFeedPerBirdGm) || 0
                    : Number(line.femaleAvgGm) || Number(line.avgFeedPerBirdGm) || 0,
                recordedByName: ent.recordedByName || '—',
                isExactAlloc,
              });
            }
          };

          checkSide(line.formulation, line.feedQtyKg, line.feedBatchAllocations, 'Feed');
          checkSide(line.maleFormulation, line.maleFeedQtyKg, line.maleFeedBatchAllocations, 'Male Feed');
        }
      }

      shedIssues.sort((a, b) => {
        const dCmp = String(b.entryDate || '').localeCompare(String(a.entryDate || ''));
        if (dCmp !== 0) return dCmp;
        return new Date(b.createdAt) - new Date(a.createdAt);
      });

      const relatedBatches = [...allSiblingBatches]
        .sort((a, b) => new Date(b.productionDate || b.createdAt) - new Date(a.productionDate || a.createdAt))
        .map((sb) => ({
          _id: sb._id,
          batchNumber: sb.batchNumber,
          productionDate: sb.productionDate,
          batchTons: sb.batchTons,
          producedQty: roundQty(sb.totalProducedKg),
          availableQty: roundQty(sb.remainingQtyKg ?? 0),
          baseUom: 'kg',
          status: (Number(sb.remainingQtyKg) || 0) > 0 ? 'ACTIVE' : 'DEPLETED',
        }));

      return res.json({
        mode: 'FEED_BATCH',
        batch: {
          _id: curBatch._id,
          batchNumber: curBatch.batchNumber,
          productionDate: curBatch.productionDate,
          createdAt: curBatch.createdAt,
          batchTons: curBatch.batchTons,
          grossProducedKg: roundQty(curBatch.grossProducedKg),
          lossKg: roundQty(curBatch.lossKg),
          totalProducedKg,
          availableQty: remainingQtyKg,
          consumedQtyKg,
          farmTotalQty: roundQty(farmStock?.currentQty ?? 0),
          baseUom: 'kg',
          farm: curBatch.farm,
          formulation: curBatch.formulation,
          preparedBy: curBatch.preparedBy || curBatch.createdBy?.name || 'Mill Operator',
          ingredientsUsed: curBatch.ingredientsUsed || [],
          extraGeneralMedicines: curBatch.extraGeneralMedicines || [],
          shedBreakdown,
        },
        relatedBatches,
        timeline: {
          shedIssues,
        },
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
            status: 'COMPLETED',
            'ingredientsUsed.batchAllocations.inwardId': targetInward._id,
          })
            .populate('formulation', 'feedName feedType')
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
          const feedLabel = prod.formulation?.feedName || prod.feedName || prod.feedType || 'Feed Mill';
          feedBreakdown[feedLabel] = roundQty((feedBreakdown[feedLabel] || 0) + batchDeducted);
          productionEvents.push({
            _id: prod._id,
            batchNumber: prod.batchNumber,
            productionDate: prod.productionDate,
            feedName: prod.formulation?.feedName || prod.feedName,
            feedType: prod.formulation?.feedType || prod.feedType,
            actualFeedKg: prod.totalProducedKg || prod.actualFeedKg,
            operatorName: prod.preparedBy || prod.operatorName || 'Mill Operator',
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
        status: 'COMPLETED',
        ...farmMatch,
        'ingredientsUsed.item': itemIdObj,
      })
        .populate('formulation', 'feedName feedType')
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
        const feedLabel = prod.formulation?.feedName || prod.feedName || prod.feedType || 'Feed Mill';
        feedBreakdown[feedLabel] = roundQty((feedBreakdown[feedLabel] || 0) + itemUsed);
        productionEvents.push({
          _id: prod._id,
          batchNumber: prod.batchNumber,
          productionDate: prod.productionDate,
          feedName: prod.formulation?.feedName || prod.feedName,
          feedType: prod.formulation?.feedType || prod.feedType,
          actualFeedKg: prod.totalProducedKg || prod.actualFeedKg,
          operatorName: prod.preparedBy || prod.operatorName || 'Mill Operator',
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
