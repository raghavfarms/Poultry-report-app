import mongoose from 'mongoose';
import DailyFlockShedEntry from '../models/DailyFlockShedEntry.js';
import Flock from '../models/Flock.js';
import FarmStock from '../models/FarmStock.js';
import FeedFormulation from '../models/FeedFormulation.js';
import Firm from '../../models/Firm.js';
import { canAccessFirm } from '../../middleware/auth.js';
import { getPermittedFirmsForModule } from '../../utils/userFirms.js';
import { recomputeFlockTotals } from './flockController.js';
import {
  allocateFeedBatchesFIFO,
  restoreFeedBatches,
} from '../services/feedBatchFifoService.js';
import { validateEntryDateWindow } from '../services/dateWindowService.js';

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

async function getNextFlockEntryNumberStart() {
  const docs = await DailyFlockShedEntry.find({ entryNumber: /^DFS-\d+$/ })
    .select('entryNumber')
    .lean();
  let maxNum = 0;
  for (const d of docs) {
    const n = parseInt(String(d.entryNumber).replace('DFS-', ''), 10);
    if (!Number.isNaN(n) && n > maxNum) maxNum = n;
  }
  return maxNum + 1;
}

async function getNextFlockEntryNumber() {
  const next = await getNextFlockEntryNumberStart();
  return `DFS-${String(next).padStart(4, '0')}`;
}

// Uses shared recomputeFlockTotals from flockController.js

async function recalculateFlockEntryTimeline(flockId, existingFlock = null) {
  const flock =
    existingFlock ||
    (await Flock.findById(flockId).populate('placements.shed', 'name code'));
  if (!flock) return null;

  recomputeFlockTotals(flock);

  const running = new Map();
  for (const p of flock.placements || []) {
    const sid = String(p.shed?._id || p.shed);
    running.set(sid, {
      F: Math.max(
        0,
        (Number(p.femaleBirds) || 0) -
          (Number(p.openingMortalityFemale) || 0) -
          (Number(p.shiftedOutFemale) || 0)
      ),
      M: Math.max(
        0,
        (Number(p.maleBirds) || 0) -
          (Number(p.openingMortalityMale) || 0) -
          (Number(p.shiftedOutMale) || 0)
      ),
    });
  }

  running.set('UNPLACED', {
    F: Math.max(
      0,
      (Number(flock.unplacedFemaleBirds) || 0) -
        (Number(flock.unplacedOpeningMortalityFemale) || 0) -
        (Number(flock.unplacedShiftedOutFemale) || 0)
    ),
    M: Math.max(
      0,
      (Number(flock.unplacedMaleBirds) || 0) -
        (Number(flock.unplacedOpeningMortalityMale) || 0) -
        (Number(flock.unplacedShiftedOutMale) || 0)
    ),
  });

  const chronological = await DailyFlockShedEntry.find({
    flock: flock._id,
    status: 'COMPLETED',
  }).sort({ entryDate: 1, createdAt: 1 });

  for (const ent of chronological) {
    let dirty = false;
    for (const line of ent.shedEntries || []) {
      const key = line.shed ? String(line.shed) : 'UNPLACED';
      const cur = running.get(key) || { F: 0, M: 0 };
      const nextF = Math.max(0, cur.F - (Number(line.femaleMortality) || 0));
      const nextM = Math.max(0, cur.M - (Number(line.maleMortality) || 0));
      running.set(key, { F: nextF, M: nextM });

      const nextTotal = nextF + nextM;
      const feedKg = Number(line.feedQtyKg) || 0;
      const maleFeedKg = Number(line.maleFeedQtyKg) || 0;
      const combined = Number((feedKg + maleFeedKg).toFixed(3));
      const nextAvg =
        nextTotal > 0 && combined > 0 ? Number(((combined * 1000) / nextTotal).toFixed(1)) : 0;
      const nextFemaleAvg =
        maleFeedKg > 0 && nextF > 0 && feedKg > 0
          ? Number(((feedKg * 1000) / nextF).toFixed(1))
          : 0;
      const nextMaleAvg =
        maleFeedKg > 0 && nextM > 0 ? Number(((maleFeedKg * 1000) / nextM).toFixed(1)) : 0;

      if (
        line.liveFemaleAfter !== nextF ||
        line.liveMaleAfter !== nextM ||
        line.liveBirdsAfter !== nextTotal ||
        line.avgFeedPerBirdGm !== nextAvg ||
        line.femaleAvgGm !== nextFemaleAvg ||
        line.maleAvgGm !== nextMaleAvg
      ) {
        line.liveFemaleAfter = nextF;
        line.liveMaleAfter = nextM;
        line.liveBirdsAfter = nextTotal;
        line.avgFeedPerBirdGm = nextAvg;
        line.femaleAvgGm = nextFemaleAvg;
        line.maleAvgGm = nextMaleAvg;
        dirty = true;
      }
    }
    if (dirty) {
      await ent.save();
    }
  }

  return flock;
}

function getUnplacedLiveCounts(flock) {
  const F = Math.max(
    0,
    (Number(flock.unplacedFemaleBirds) || 0) -
      (Number(flock.unplacedOpeningMortalityFemale) || 0) -
      (Number(flock.unplacedDailyMortalityFemale) || 0) -
      (Number(flock.unplacedShiftedOutFemale) || 0)
  );
  const M = Math.max(
    0,
    (Number(flock.unplacedMaleBirds) || 0) -
      (Number(flock.unplacedOpeningMortalityMale) || 0) -
      (Number(flock.unplacedDailyMortalityMale) || 0) -
      (Number(flock.unplacedShiftedOutMale) || 0)
  );
  return { F, M };
}

function accumulateEntryFeedNeeds(lines = []) {
  const needed = new Map();
  for (const line of lines) {
    const fId = line.formulationId || (line.formulation ? String(line.formulation) : null);
    const fQty = Number(line.feedQtyKg) || 0;
    if (fId && fQty > 0) {
      needed.set(fId, Number(((needed.get(fId) || 0) + fQty).toFixed(3)));
    }
    const mId = line.maleFormulationId || (line.maleFormulation ? String(line.maleFormulation) : null);
    const mQty = Number(line.maleFeedQtyKg) || 0;
    if (mId && mQty > 0) {
      needed.set(mId, Number(((needed.get(mId) || 0) + mQty).toFixed(3)));
    }
  }
  return needed;
}

function accumulateEntryMortByKey(lines = []) {
  const mortMap = new Map();
  for (const line of lines) {
    const key = line.shed ? String(line.shed) : 'UNPLACED';
    const prev = mortMap.get(key) || { F: 0, M: 0 };
    mortMap.set(key, {
      F: prev.F + (Number(line.femaleMortality) || 0),
      M: prev.M + (Number(line.maleMortality) || 0),
    });
  }
  return mortMap;
}

function parseAndValidateShedLines({ flock, placementMap, shedEntries, oldMortByKey = new Map() }) {
  const { F: uLiveF, M: uLiveM } = getUnplacedLiveCounts(flock);
  const parsedLines = [];
  const feedNeededByFormulation = new Map();

  for (const row of shedEntries) {
    const rawShed = String(row.shed || '').trim();
    const isUnplaced = !rawShed || rawShed === 'UNPLACED';
    const shedId = isUnplaced ? null : rawShed;
    const key = shedId || 'UNPLACED';
    const feedQtyKg = Number(row.feedQtyKg) || 0;
    const maleFeedQtyKg = Number(row.maleFeedQtyKg) || 0;
    const femMort = Number(row.femaleMortality) || 0;
    const maleMort = Number(row.maleMortality) || 0;

    if (feedQtyKg === 0 && maleFeedQtyKg === 0 && femMort === 0 && maleMort === 0) continue;

    const oldMort = oldMortByKey.get(key) || { F: 0, M: 0 };

    if (isUnplaced) {
      if ((flock.placements || []).length > 0 && uLiveF + uLiveM + oldMort.F + oldMort.M <= 0) {
        return {
          error: 'Select a shed assigned to this Flock (no unplaced birds remaining).',
          status: 400,
        };
      }
    } else if (!mongoose.Types.ObjectId.isValid(shedId) || !placementMap.has(shedId)) {
      return {
        error: 'Each entry must belong to a shed assigned to the selected Flock.',
        status: 400,
      };
    }

    if (feedQtyKg < 0 || maleFeedQtyKg < 0 || femMort < 0 || maleMort < 0) {
      return { error: 'Feed quantity and mortality cannot be negative.', status: 400 };
    }
    if (!Number.isInteger(femMort) || !Number.isInteger(maleMort)) {
      return { error: 'Mortality counts must be whole numbers.', status: 400 };
    }

    const placement = shedId ? placementMap.get(shedId) : null;
    const shedLabel = isUnplaced
      ? row.shedName || 'Brooding / Whole Flock'
      : placement.shed?.name || row.shedName || 'Shed';
    const availLiveF = (isUnplaced ? uLiveF : Number(placement.liveFemale) || 0) + oldMort.F;
    const availLiveM = (isUnplaced ? uLiveM : Number(placement.liveMale) || 0) + oldMort.M;

    if (femMort > availLiveF) {
      return {
        error: `${shedLabel}: Female mortality (${femMort}) exceeds live females (${availLiveF}).`,
        status: 400,
      };
    }
    if (maleMort > availLiveM) {
      return {
        error: `${shedLabel}: Male mortality (${maleMort}) exceeds live males (${availLiveM}).`,
        status: 400,
      };
    }

    let formulationId = null;
    if (feedQtyKg > 0) {
      if (!row.formulationId || !mongoose.Types.ObjectId.isValid(row.formulationId)) {
        return {
          error: `${shedLabel}: Select a Prepared Feed when issuing ${feedQtyKg} kg feed.`,
          status: 400,
        };
      }
      formulationId = String(row.formulationId);
      feedNeededByFormulation.set(
        formulationId,
        Number(((feedNeededByFormulation.get(formulationId) || 0) + feedQtyKg).toFixed(3))
      );
    }

    let maleFormulationId = null;
    if (maleFeedQtyKg > 0) {
      if (!row.maleFormulationId || !mongoose.Types.ObjectId.isValid(row.maleFormulationId)) {
        return {
          error: `${shedLabel}: Select a Male Feed when issuing ${maleFeedQtyKg} kg male feed.`,
          status: 400,
        };
      }
      maleFormulationId = String(row.maleFormulationId);
      feedNeededByFormulation.set(
        maleFormulationId,
        Number(((feedNeededByFormulation.get(maleFormulationId) || 0) + maleFeedQtyKg).toFixed(3))
      );
    }

    parsedLines.push({
      shedId,
      shedName: shedLabel,
      formulationId,
      feedQtyKg: Number(feedQtyKg.toFixed(3)),
      maleFormulationId,
      maleFeedQtyKg: Number(maleFeedQtyKg.toFixed(3)),
      femaleMortality: femMort,
      maleMortality: maleMort,
    });
  }

  if (parsedLines.length === 0) {
    return { error: 'Enter feed quantity or mortality for at least one shed.', status: 400 };
  }

  return { parsedLines, feedNeededByFormulation };
}

async function applyNetFeedStockDeltas({ farmId, oldNeededMap, newNeededMap, userId }) {
  const allFormIds = Array.from(new Set([...oldNeededMap.keys(), ...newNeededMap.keys()]));
  const formulationDocs = allFormIds.length
    ? await FeedFormulation.find({ _id: { $in: allFormIds } }).select('feedName').lean()
    : [];
  const formNameMap = new Map(formulationDocs.map((f) => [String(f._id), f.feedName]));

  const deltas = new Map();
  const toDeductIds = [];
  for (const fId of allFormIds) {
    const delta = Number(((newNeededMap.get(fId) || 0) - (oldNeededMap.get(fId) || 0)).toFixed(3));
    if (Math.abs(delta) > 0.0001) {
      deltas.set(fId, delta);
      if (delta > 0) toDeductIds.push(fId);
    }
  }

  if (toDeductIds.length > 0) {
    const stocks = await FarmStock.find({
      farm: farmId,
      stockCategory: 'FINISHED_FEED',
      formulation: { $in: toDeductIds },
    })
      .select('formulation currentQty')
      .lean();
    const stockMap = new Map(stocks.map((s) => [String(s.formulation), Number(s.currentQty) || 0]));

    for (const fId of toDeductIds) {
      const needed = deltas.get(fId);
      const avail = stockMap.get(fId) || 0;
      if (avail + 0.0001 < needed) {
        const fname = formNameMap.get(fId) || 'Prepared Feed';
        return {
          error: `Insufficient Prepared Feed "${fname}" (need ${needed} kg more, available ${avail} kg). Produce feed first.`,
          status: 400,
        };
      }
    }

    const deductedFeeds = [];
    for (const fId of toDeductIds) {
      const needed = deltas.get(fId);
      const deducted = await FarmStock.findOneAndUpdate(
        {
          farm: farmId,
          stockCategory: 'FINISHED_FEED',
          formulation: fId,
          currentQty: { $gte: needed },
        },
        {
          $inc: { currentQty: -needed },
          $set: { lastUpdatedBy: userId },
        },
        { new: true }
      );
      if (!deducted) {
        for (const prev of deductedFeeds) {
          await FarmStock.findOneAndUpdate(
            { farm: farmId, stockCategory: 'FINISHED_FEED', formulation: prev.fId },
            { $inc: { currentQty: prev.needed }, $set: { lastUpdatedBy: userId } }
          );
        }
        return {
          error: `Concurrent stock change for "${formNameMap.get(fId) || 'Prepared Feed'}". Please retry.`,
          status: 400,
        };
      }
      deductedFeeds.push({ fId, needed });
    }
  }

  // Refund net reduced quantities back to FarmStock
  for (const [fId, delta] of deltas.entries()) {
    if (delta < -0.0001) {
      await FarmStock.findOneAndUpdate(
        { farm: farmId, stockCategory: 'FINISHED_FEED', formulation: fId },
        { $inc: { currentQty: Math.abs(delta) }, $set: { lastUpdatedBy: userId } }
      );
    }
  }

  return { formNameMap };
}

function buildFinalShedEntries(flock, placementMap, parsedLines, formNameMap) {
  const { F: unplacedLiveFemaleAfter, M: unplacedLiveMaleAfter } = getUnplacedLiveCounts(flock);
  const unplacedLiveAfter = unplacedLiveFemaleAfter + unplacedLiveMaleAfter;

  const finalShedEntries = parsedLines.map((line) => {
    const p = line.shedId ? placementMap.get(line.shedId) : null;
    const liveFemaleAfter = p ? Number(p.liveFemale) || 0 : unplacedLiveFemaleAfter;
    const liveMaleAfter = p ? Number(p.liveMale) || 0 : unplacedLiveMaleAfter;
    const liveBirdsAfter = p ? Number(p.liveTotal) || 0 : unplacedLiveAfter;
    const combinedFeedKg = Number((line.feedQtyKg + line.maleFeedQtyKg).toFixed(3));
    const avgFeedPerBirdGm =
      liveBirdsAfter > 0 && combinedFeedKg > 0
        ? Number(((combinedFeedKg * 1000) / liveBirdsAfter).toFixed(1))
        : 0;
    const femaleAvgGm =
      line.maleFeedQtyKg > 0 && liveFemaleAfter > 0 && line.feedQtyKg > 0
        ? Number(((line.feedQtyKg * 1000) / liveFemaleAfter).toFixed(1))
        : 0;
    const maleAvgGm =
      line.maleFeedQtyKg > 0 && liveMaleAfter > 0
        ? Number(((line.maleFeedQtyKg * 1000) / liveMaleAfter).toFixed(1))
        : 0;

    return {
      shed: line.shedId || null,
      shedName: line.shedName,
      formulation: line.formulationId,
      feedName: line.formulationId ? formNameMap.get(line.formulationId) || '' : '',
      feedQtyKg: line.feedQtyKg,
      feedBatchAllocations: line.feedBatchAllocations || [],
      maleFormulation: line.maleFormulationId,
      maleFeedName: line.maleFormulationId ? formNameMap.get(line.maleFormulationId) || '' : '',
      maleFeedQtyKg: line.maleFeedQtyKg,
      maleFeedBatchAllocations: line.maleFeedBatchAllocations || [],
      femaleMortality: line.femaleMortality,
      maleMortality: line.maleMortality,
      totalMortality: line.femaleMortality + line.maleMortality,
      liveFemaleAfter,
      liveMaleAfter,
      liveBirdsAfter,
      avgFeedPerBirdGm,
      femaleAvgGm,
      maleAvgGm,
    };
  });

  const totalFeedKg = Number(
    finalShedEntries.reduce((s, r) => s + r.feedQtyKg + r.maleFeedQtyKg, 0).toFixed(3)
  );
  const totalFemaleMortality = finalShedEntries.reduce((s, r) => s + r.femaleMortality, 0);
  const totalMaleMortality = finalShedEntries.reduce((s, r) => s + r.maleMortality, 0);
  const totalMortality = totalFemaleMortality + totalMaleMortality;

  return {
    finalShedEntries,
    totalFeedKg,
    totalFemaleMortality,
    totalMaleMortality,
    totalMortality,
  };
}

// 1. CREATE Daily Flock Shed Feed & Mortality Entry
// POST /api/feed-med-raw/flock-entries
export async function createDailyFlockShedEntry(req, res) {
  try {
    const {
      farm,
      flockId,
      entryDate,
      shedEntries = [],
      recordedByName = '',
      notes = '',
    } = req.body;

    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    if (!canAccessFirm(req.user, farmId, 'feed-med-raw')) {
      return res.status(403).json({ success: false, message: 'You do not have access to this farm.' });
    }
    if (!flockId || !mongoose.Types.ObjectId.isValid(flockId)) {
      return res.status(400).json({ success: false, message: 'Valid Active Flock is required.' });
    }

    const flock = await Flock.findById(flockId).populate('placements.shed', 'name code');
    if (!flock || flock.status !== 'Active') {
      return res.status(404).json({ success: false, message: 'Active Flock not found.' });
    }

    if (!Array.isArray(shedEntries) || shedEntries.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Enter feed quantity or daily mortality for at least one shed.',
      });
    }

    recomputeFlockTotals(flock);

    const placementMap = new Map(
      (flock.placements || []).map((p) => [String(p.shed?._id || p.shed), p])
    );

    const validation = parseAndValidateShedLines({ flock, placementMap, shedEntries });
    if (validation.error) {
      return res.status(validation.status).json({ success: false, message: validation.error });
    }
    const { parsedLines, feedNeededByFormulation } = validation;

    const dateCheck = validateEntryDateWindow(entryDate, req.user?.role, 'Entry Date');
    if (dateCheck.error) {
      return res.status(dateCheck.status).json({ success: false, message: dateCheck.error });
    }

    // Strict 1-entry-per-flock-per-day guard (existing entry stays untouched)
    const duplicateEntry = await DailyFlockShedEntry.findOne({
      flock: flock._id,
      entryDate: dateCheck.ymd,
      status: 'COMPLETED',
    })
      .select('entryNumber')
      .lean();
    if (duplicateEntry) {
      return res.status(409).json({
        success: false,
        message: `Duplicate entry: ${flock.flockName || flock.code} already has an entry (${duplicateEntry.entryNumber}) on ${dateCheck.ymd}. Only 1 entry per day is allowed — existing entry remains unchanged.`,
      });
    }

    const stockResult = await applyNetFeedStockDeltas({
      farmId,
      oldNeededMap: new Map(),
      newNeededMap: feedNeededByFormulation,
      userId: req.user._id,
    });
    if (stockResult.error) {
      return res.status(stockResult.status).json({ success: false, message: stockResult.error });
    }
    const { formNameMap } = stockResult;

    // Allocate FIFO from live FeedProductionBatch docs for exact per-batch Traceability
    for (const line of parsedLines) {
      if (line.feedQtyKg > 0 && line.formulationId) {
        line.feedBatchAllocations = await allocateFeedBatchesFIFO({
          farmId,
          formulationId: line.formulationId,
          qtyKg: line.feedQtyKg,
        });
      }
      if (line.maleFeedQtyKg > 0 && line.maleFormulationId) {
        line.maleFeedBatchAllocations = await allocateFeedBatchesFIFO({
          farmId,
          formulationId: line.maleFormulationId,
          qtyKg: line.maleFeedQtyKg,
        });
      }
    }

    // Apply Daily Mortality to Flock placements (or unplaced pool) & recompute live birds
    for (const line of parsedLines) {
      if (line.femaleMortality > 0 || line.maleMortality > 0) {
        if (line.shedId) {
          const placement = placementMap.get(line.shedId);
          placement.dailyMortalityFemale = (Number(placement.dailyMortalityFemale) || 0) + line.femaleMortality;
          placement.dailyMortalityMale = (Number(placement.dailyMortalityMale) || 0) + line.maleMortality;
        } else {
          flock.unplacedDailyMortalityFemale =
            (Number(flock.unplacedDailyMortalityFemale) || 0) + line.femaleMortality;
          flock.unplacedDailyMortalityMale =
            (Number(flock.unplacedDailyMortalityMale) || 0) + line.maleMortality;
        }
      }
    }
    recomputeFlockTotals(flock);
    await flock.save();

    const {
      finalShedEntries,
      totalFeedKg,
      totalFemaleMortality,
      totalMaleMortality,
      totalMortality,
    } = buildFinalShedEntries(flock, placementMap, parsedLines, formNameMap);

    const entryNumber = await getNextFlockEntryNumber();
    const created = await DailyFlockShedEntry.create({
      entryNumber,
      entryDate: dateCheck.ymd,
      farm: farmId,
      flock: flock._id,
      flockCode: flock.code || '',
      flockName: flock.flockName || '',
      shedEntries: finalShedEntries,
      totalFeedKg,
      totalFemaleMortality,
      totalMaleMortality,
      totalMortality,
      recordedByName: String(recordedByName || req.user?.name || '').trim(),
      notes: String(notes || '').trim(),
      status: 'COMPLETED',
      createdBy: req.user._id,
    });

    await recalculateFlockEntryTimeline(flock._id, flock);

    const populated = await DailyFlockShedEntry.findById(created._id)
      .populate('farm', 'name code')
      .populate('flock', 'code flockName placementDate endDate liveTotalBirds')
      .populate('createdBy', 'name email')
      .lean();

    return res.status(201).json({
      success: true,
      message: `Entry ${entryNumber} saved (${totalFeedKg} kg feed, ${totalMortality} mortality). Live birds: ${flock.liveTotalBirds.toLocaleString()}.`,
      entry: populated,
      flock,
    });
  } catch (err) {
    console.error('Error creating daily flock shed entry:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 1a. BULK CREATE Daily Flock Shed Entries across Multiple Flocks on One Date (Atomic Shared Feed Pool + Rollback Safe)
// POST /api/feed-med-raw/flock-entries/bulk
export async function bulkCreateDailyFlockShedEntries(req, res) {
  try {
    const {
      farm,
      entryDate,
      flockEntries = [],
      recordedByName = '',
      notes = '',
    } = req.body || {};

    const farmId = await resolveFarmId(farm);
    if (!farmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }
    if (!canAccessFirm(req.user, farmId, 'feed-med-raw')) {
      return res.status(403).json({ success: false, message: 'You do not have access to this farm.' });
    }

    const dateCheck = validateEntryDateWindow(entryDate, req.user?.role, 'Entry Date');
    if (dateCheck.error) {
      return res.status(dateCheck.status).json({ success: false, message: dateCheck.error });
    }

    // Strict 1-entry-per-flock-per-day guard (existing entry stays untouched)
    const duplicateEntry = await DailyFlockShedEntry.findOne({
      flock: flock._id,
      entryDate: dateCheck.ymd,
      status: 'COMPLETED',
    })
      .select('entryNumber')
      .lean();
    if (duplicateEntry) {
      return res.status(409).json({
        success: false,
        message: `Duplicate entry: ${flock.flockName || flock.code} already has an entry (${duplicateEntry.entryNumber}) on ${dateCheck.ymd}. Only 1 entry per day is allowed — existing entry remains unchanged.`,
      });
    }

    if (!Array.isArray(flockEntries) || flockEntries.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Enter feed quantity or daily mortality for at least one flock.',
      });
    }

    // 1. Validate EVERY flock & shed row upfront + pool shared feeds (e.g. Male Feed) BEFORE any DB write
    const preparedBlocks = [];
    const totalNeededByFormulation = new Map();
    const seenFlockIds = new Set();

    for (const fe of flockEntries) {
      const fId = String(fe?.flockId || '').trim();
      if (!fId || !mongoose.Types.ObjectId.isValid(fId)) {
        return res.status(400).json({ success: false, message: 'Valid Flock ID is required.' });
      }
      if (seenFlockIds.has(fId)) {
        return res.status(400).json({ success: false, message: 'Duplicate flock in single submission.' });
      }
      seenFlockIds.add(fId);

      const rawRows = Array.isArray(fe.shedEntries) ? fe.shedEntries : [];
      const nonZeroRows = rawRows.filter(
        (r) =>
          (Number(r?.feedQtyKg) || 0) !== 0 ||
          (Number(r?.maleFeedQtyKg) || 0) !== 0 ||
          (Number(r?.femaleMortality) || 0) !== 0 ||
          (Number(r?.maleMortality) || 0) !== 0
      );
      if (nonZeroRows.length === 0) continue;

      const flock = await Flock.findById(fId).populate('placements.shed', 'name code');
      if (!flock || flock.status !== 'Active' || String(flock.farm) !== String(farmId)) {
        return res.status(404).json({
          success: false,
          message: `Active Flock (${fId}) not found on this farm.`,
        });
      }

      recomputeFlockTotals(flock);
      const placementMap = new Map(
        (flock.placements || []).map((p) => [String(p.shed?._id || p.shed), p])
      );

      const validation = parseAndValidateShedLines({
        flock,
        placementMap,
        shedEntries: nonZeroRows,
      });
      if (validation.error) {
        return res.status(validation.status).json({
          success: false,
          message: `${flock.flockName || flock.code}: ${validation.error}`,
        });
      }

      for (const [formId, qty] of validation.feedNeededByFormulation.entries()) {
        totalNeededByFormulation.set(
          formId,
          Number(((totalNeededByFormulation.get(formId) || 0) + qty).toFixed(3))
        );
      }

      preparedBlocks.push({
        flock,
        placementMap,
        parsedLines: validation.parsedLines,
      });
    }

    if (preparedBlocks.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Enter feed quantity or daily mortality in at least one shed.',
      });
    }

    // Strict 1-entry-per-flock-per-day guard across all non-empty blocks (existing entries remain untouched)
    const duplicateEntries = await DailyFlockShedEntry.find({
      flock: { $in: preparedBlocks.map((b) => b.flock._id) },
      entryDate: dateCheck.ymd,
      status: 'COMPLETED',
    })
      .select('flockName flockCode entryNumber')
      .lean();
    if (duplicateEntries.length > 0) {
      const dupList = duplicateEntries
        .map((d) => `${d.flockName || d.flockCode} (${d.entryNumber})`)
        .join(', ');
      return res.status(409).json({
        success: false,
        message: `Duplicate entry blocked for ${dateCheck.ymd}: ${dupList} already entered. Only 1 entry per flock per day is allowed — existing entry remains unchanged.`,
      });
    }

    // 2. Atomically verify & deduct combined feed requirements (catches shared Male Feed shortage!)
    const stockResult = await applyNetFeedStockDeltas({
      farmId,
      oldNeededMap: new Map(),
      newNeededMap: totalNeededByFormulation,
      userId: req.user._id,
    });
    if (stockResult.error) {
      return res.status(stockResult.status).json({ success: false, message: stockResult.error });
    }
    const { formNameMap } = stockResult;

    // 3. Persist each flock entry with rollback protection on unexpected failure
    let nextSeq = await getNextFlockEntryNumberStart();
    const createdIds = [];
    const mutatedBatchAllocations = [];
    const mutatedFlocksSnapshot = [];

    try {
      const cleanOperator = String(recordedByName || req.user?.name || '').trim();
      const cleanNotes = String(notes || '').trim();
      let grandFeedKg = 0;
      let grandMort = 0;

      for (const block of preparedBlocks) {
        const { flock, placementMap, parsedLines } = block;

        mutatedFlocksSnapshot.push({
          flock,
          unplacedF: Number(flock.unplacedDailyMortalityFemale) || 0,
          unplacedM: Number(flock.unplacedDailyMortalityMale) || 0,
          placementMorts: (flock.placements || []).map((p) => ({
            p,
            f: Number(p.dailyMortalityFemale) || 0,
            m: Number(p.dailyMortalityMale) || 0,
          })),
        });

        for (const line of parsedLines) {
          if (line.feedQtyKg > 0 && line.formulationId) {
            line.feedBatchAllocations = await allocateFeedBatchesFIFO({
              farmId,
              formulationId: line.formulationId,
              qtyKg: line.feedQtyKg,
            });
            mutatedBatchAllocations.push(...line.feedBatchAllocations);
          }
          if (line.maleFeedQtyKg > 0 && line.maleFormulationId) {
            line.maleFeedBatchAllocations = await allocateFeedBatchesFIFO({
              farmId,
              formulationId: line.maleFormulationId,
              qtyKg: line.maleFeedQtyKg,
            });
            mutatedBatchAllocations.push(...line.maleFeedBatchAllocations);
          }
        }

        for (const line of parsedLines) {
          if (line.femaleMortality > 0 || line.maleMortality > 0) {
            if (line.shedId) {
              const placement = placementMap.get(line.shedId);
              placement.dailyMortalityFemale =
                (Number(placement.dailyMortalityFemale) || 0) + line.femaleMortality;
              placement.dailyMortalityMale =
                (Number(placement.dailyMortalityMale) || 0) + line.maleMortality;
            } else {
              flock.unplacedDailyMortalityFemale =
                (Number(flock.unplacedDailyMortalityFemale) || 0) + line.femaleMortality;
              flock.unplacedDailyMortalityMale =
                (Number(flock.unplacedDailyMortalityMale) || 0) + line.maleMortality;
            }
          }
        }
        recomputeFlockTotals(flock);
        await flock.save();

        const {
          finalShedEntries,
          totalFeedKg,
          totalFemaleMortality,
          totalMaleMortality,
          totalMortality,
        } = buildFinalShedEntries(flock, placementMap, parsedLines, formNameMap);

        const entryNumber = `DFS-${String(nextSeq).padStart(4, '0')}`;
        nextSeq += 1;

        const created = await DailyFlockShedEntry.create({
          entryNumber,
          entryDate: dateCheck.ymd,
          farm: farmId,
          flock: flock._id,
          flockCode: flock.code || '',
          flockName: flock.flockName || '',
          shedEntries: finalShedEntries,
          totalFeedKg,
          totalFemaleMortality,
          totalMaleMortality,
          totalMortality,
          recordedByName: cleanOperator,
          notes: cleanNotes,
          status: 'COMPLETED',
          createdBy: req.user._id,
        });

        createdIds.push(created._id);
        await recalculateFlockEntryTimeline(flock._id, flock);
        grandFeedKg += totalFeedKg;
        grandMort += totalMortality;
      }

      const entries = await DailyFlockShedEntry.find({ _id: { $in: createdIds } })
        .populate('farm', 'name code')
        .populate('flock', 'code flockName placementDate endDate liveTotalBirds')
        .populate('createdBy', 'name email')
        .lean();

      return res.status(201).json({
        success: true,
        count: entries.length,
        message: `Saved ${entries.length} flock ${entries.length === 1 ? 'entry' : 'entries'} for ${dateCheck.ymd} (${Number(grandFeedKg.toFixed(3)).toLocaleString()} kg feed, ${grandMort} mortality).`,
        entries,
      });
    } catch (persistErr) {
      // Roll back FarmStock, FIFO batch allocations, Flocks & any created entries cleanly
      if (createdIds.length > 0) {
        await DailyFlockShedEntry.deleteMany({ _id: { $in: createdIds } }).catch(() => {});
      }
      if (mutatedBatchAllocations.length > 0) {
        await restoreFeedBatches(mutatedBatchAllocations).catch(() => {});
      }
      for (const snap of mutatedFlocksSnapshot) {
        snap.flock.unplacedDailyMortalityFemale = snap.unplacedF;
        snap.flock.unplacedDailyMortalityMale = snap.unplacedM;
        for (const pm of snap.placementMorts) {
          pm.p.dailyMortalityFemale = pm.f;
          pm.p.dailyMortalityMale = pm.m;
        }
        recomputeFlockTotals(snap.flock);
        await snap.flock.save().catch(() => {});
      }
      await applyNetFeedStockDeltas({
        farmId,
        oldNeededMap: totalNeededByFormulation,
        newNeededMap: new Map(),
        userId: req.user._id,
      }).catch(() => {});
      throw persistErr;
    }
  } catch (err) {
    console.error('Error bulk creating daily flock shed entries:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 1b. UPDATE Daily Flock Shed Feed & Mortality Entry (Consistent Stock + Flock + Timeline)
// PUT /api/feed-med-raw/flock-entries/:id
export async function updateDailyFlockShedEntry(req, res) {
  try {
    const existing = await DailyFlockShedEntry.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Flock shed entry not found.' });
    }
    if (existing.status === 'CANCELLED') {
      return res.status(400).json({ success: false, message: 'Cancelled entries cannot be edited.' });
    }

    const flock = await Flock.findById(existing.flock).populate('placements.shed', 'name code');
    if (!flock) {
      return res.status(404).json({ success: false, message: 'Flock for this entry was not found.' });
    }

    const { entryDate, shedEntries = [], recordedByName, notes } = req.body;
    if (entryDate) {
      const cleanNext = String(entryDate).slice(0, 10);
      if (cleanNext !== existing.entryDate) {
        const dateCheck = validateEntryDateWindow(entryDate, req.user?.role, 'Entry Date');
        if (dateCheck.error) {
          return res.status(dateCheck.status).json({ success: false, message: dateCheck.error });
        }
        const dupOnTargetDate = await DailyFlockShedEntry.findOne({
          _id: { $ne: existing._id },
          flock: existing.flock,
          entryDate: dateCheck.ymd,
          status: 'COMPLETED',
        })
          .select('entryNumber')
          .lean();
        if (dupOnTargetDate) {
          return res.status(409).json({
            success: false,
            message: `Duplicate entry: ${existing.flockName || existing.flockCode} already has an entry (${dupOnTargetDate.entryNumber}) on ${dateCheck.ymd}. Existing entry remains unchanged.`,
          });
        }
      } else {
        const futureOnly = validateEntryDateWindow(entryDate, 'admin', 'Entry Date');
        if (futureOnly.error) {
          return res.status(futureOnly.status).json({ success: false, message: futureOnly.error });
        }
      }
    }
    if (!Array.isArray(shedEntries) || shedEntries.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Enter feed quantity or daily mortality for at least one shed.',
      });
    }

    recomputeFlockTotals(flock);
    const placementMap = new Map(
      (flock.placements || []).map((p) => [String(p.shed?._id || p.shed), p])
    );

    const oldMortByKey = accumulateEntryMortByKey(existing.shedEntries);
    const validation = parseAndValidateShedLines({
      flock,
      placementMap,
      shedEntries,
      oldMortByKey,
    });
    if (validation.error) {
      return res.status(validation.status).json({ success: false, message: validation.error });
    }
    const { parsedLines, feedNeededByFormulation } = validation;

    const oldNeededMap = accumulateEntryFeedNeeds(existing.shedEntries);
    const stockResult = await applyNetFeedStockDeltas({
      farmId: existing.farm,
      oldNeededMap,
      newNeededMap: feedNeededByFormulation,
      userId: req.user._id,
    });
    if (stockResult.error) {
      return res.status(stockResult.status).json({ success: false, message: stockResult.error });
    }
    const { formNameMap } = stockResult;

    // Restore prior FIFO batch allocations, then allocate new FIFO batch slices
    for (const oldLine of existing.shedEntries || []) {
      if (oldLine.formulation && oldLine.feedQtyKg > 0) {
        await restoreFeedBatches({
          farmId: existing.farm,
          formulationId: oldLine.formulation,
          allocations: oldLine.feedBatchAllocations,
          fallbackQtyKg: oldLine.feedQtyKg,
        });
      }
      if (oldLine.maleFormulation && oldLine.maleFeedQtyKg > 0) {
        await restoreFeedBatches({
          farmId: existing.farm,
          formulationId: oldLine.maleFormulation,
          allocations: oldLine.maleFeedBatchAllocations,
          fallbackQtyKg: oldLine.maleFeedQtyKg,
        });
      }
    }
    for (const line of parsedLines) {
      if (line.feedQtyKg > 0 && line.formulationId) {
        line.feedBatchAllocations = await allocateFeedBatchesFIFO({
          farmId: existing.farm,
          formulationId: line.formulationId,
          qtyKg: line.feedQtyKg,
        });
      }
      if (line.maleFeedQtyKg > 0 && line.maleFormulationId) {
        line.maleFeedBatchAllocations = await allocateFeedBatchesFIFO({
          farmId: existing.farm,
          formulationId: line.maleFormulationId,
          qtyKg: line.maleFeedQtyKg,
        });
      }
    }

    // Reverse old mortality from Flock, then apply new mortality cleanly
    for (const [key, oldM] of oldMortByKey.entries()) {
      if (key === 'UNPLACED') {
        flock.unplacedDailyMortalityFemale = Math.max(
          0,
          (Number(flock.unplacedDailyMortalityFemale) || 0) - oldM.F
        );
        flock.unplacedDailyMortalityMale = Math.max(
          0,
          (Number(flock.unplacedDailyMortalityMale) || 0) - oldM.M
        );
      } else {
        const p = placementMap.get(key);
        if (p) {
          p.dailyMortalityFemale = Math.max(0, (Number(p.dailyMortalityFemale) || 0) - oldM.F);
          p.dailyMortalityMale = Math.max(0, (Number(p.dailyMortalityMale) || 0) - oldM.M);
        }
      }
    }

    for (const line of parsedLines) {
      if (line.femaleMortality > 0 || line.maleMortality > 0) {
        if (line.shedId) {
          const p = placementMap.get(line.shedId);
          p.dailyMortalityFemale = (Number(p.dailyMortalityFemale) || 0) + line.femaleMortality;
          p.dailyMortalityMale = (Number(p.dailyMortalityMale) || 0) + line.maleMortality;
        } else {
          flock.unplacedDailyMortalityFemale =
            (Number(flock.unplacedDailyMortalityFemale) || 0) + line.femaleMortality;
          flock.unplacedDailyMortalityMale =
            (Number(flock.unplacedDailyMortalityMale) || 0) + line.maleMortality;
        }
      }
    }

    recomputeFlockTotals(flock);
    await flock.save();

    const {
      finalShedEntries,
      totalFeedKg,
      totalFemaleMortality,
      totalMaleMortality,
      totalMortality,
    } = buildFinalShedEntries(flock, placementMap, parsedLines, formNameMap);

    if (entryDate) {
      existing.entryDate = String(entryDate).slice(0, 10);
    }
    existing.shedEntries = finalShedEntries;
    existing.totalFeedKg = totalFeedKg;
    existing.totalFemaleMortality = totalFemaleMortality;
    existing.totalMaleMortality = totalMaleMortality;
    existing.totalMortality = totalMortality;
    if (recordedByName !== undefined) {
      existing.recordedByName = String(recordedByName || req.user?.name || '').trim();
    }
    if (notes !== undefined) {
      existing.notes = String(notes || '').trim();
    }
    await existing.save();

    await recalculateFlockEntryTimeline(flock._id, flock);

    const populated = await DailyFlockShedEntry.findById(existing._id)
      .populate('farm', 'name code')
      .populate('flock', 'code flockName placementDate endDate liveTotalBirds')
      .populate('createdBy', 'name email')
      .lean();

    return res.json({
      success: true,
      message: `Entry ${existing.entryNumber} updated (${totalFeedKg} kg feed, ${totalMortality} mortality). Live birds: ${flock.liveTotalBirds.toLocaleString()}.`,
      entry: populated,
      flock,
    });
  } catch (err) {
    console.error('Error updating daily flock shed entry:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 2. GET Daily Flock Shed Entries
// GET /api/feed-med-raw/flock-entries
export async function getDailyFlockShedEntries(req, res) {
  try {
    const { farm, flockId, entryDate, fromDate, toDate, status } = req.query;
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
    if (flockId && mongoose.Types.ObjectId.isValid(flockId)) {
      filter.flock = flockId;
    }
    if (entryDate) {
      filter.entryDate = String(entryDate).slice(0, 10);
    } else if (fromDate || toDate) {
      filter.entryDate = {};
      if (fromDate) filter.entryDate.$gte = String(fromDate).slice(0, 10);
      if (toDate) filter.entryDate.$lte = String(toDate).slice(0, 10);
    }
    if (status && ['COMPLETED', 'CANCELLED'].includes(status)) {
      filter.status = status;
    }

    let entries = await DailyFlockShedEntry.find(filter)
      .populate('farm', 'name code')
      .populate('flock', 'code flockName placementDate endDate liveTotalBirds')
      .populate('createdBy', 'name email')
      .sort({ entryDate: -1, createdAt: -1 })
      .lean();

    // Auto-heal chronological snapshots if an older date shows fewer live birds than a newer date
    if (!entryDate && !fromDate && !toDate && entries.length > 1) {
      const seenMinLiveByShed = new Map();
      const flocksToHeal = new Set();
      // entries are newest-first: as we move backward to older dates, liveBirdsAfter must stay >= newer rows
      for (const ent of entries) {
        if (ent.status !== 'COMPLETED') continue;
        const fId = String(ent.flock?._id || ent.flock || '');
        if (!fId) continue;
        for (const line of ent.shedEntries || []) {
          const shedKey = `${fId}::${line.shed ? String(line.shed) : 'UNPLACED'}`;
          const curLive = Number(line.liveBirdsAfter) || 0;
          const prevNewestLive = seenMinLiveByShed.get(shedKey);
          if (prevNewestLive !== undefined && curLive < prevNewestLive) {
            flocksToHeal.add(fId);
          }
          seenMinLiveByShed.set(
            shedKey,
            prevNewestLive === undefined ? curLive : Math.max(prevNewestLive, curLive)
          );
        }
      }
      if (flocksToHeal.size > 0) {
        for (const fId of flocksToHeal) {
          await recalculateFlockEntryTimeline(fId);
        }
        entries = await DailyFlockShedEntry.find(filter)
          .populate('farm', 'name code')
          .populate('flock', 'code flockName placementDate endDate liveTotalBirds')
          .populate('createdBy', 'name email')
          .sort({ entryDate: -1, createdAt: -1 })
          .lean();
      }
    }

    return res.json({ success: true, count: entries.length, entries });
  } catch (err) {
    console.error('Error fetching daily flock shed entries:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 3. CANCEL Daily Flock Shed Entry (Admin reversal)
// PATCH /api/feed-med-raw/flock-entries/:id/cancel
export async function cancelDailyFlockShedEntry(req, res) {
  try {
    const entry = await DailyFlockShedEntry.findById(req.params.id);
    if (!entry) {
      return res.status(404).json({ success: false, message: 'Flock shed entry not found.' });
    }
    if (entry.status === 'CANCELLED') {
      return res.status(400).json({ success: false, message: 'This entry is already cancelled.' });
    }

    // 1. Restore FINISHED_FEED stock grouped by formulation (both Female/All and Male feed)
    const restoreMap = new Map();
    for (const line of entry.shedEntries || []) {
      if (line.formulation && line.feedQtyKg > 0) {
        const key = String(line.formulation);
        restoreMap.set(key, Number(((restoreMap.get(key) || 0) + line.feedQtyKg).toFixed(3)));
      }
      if (line.maleFormulation && line.maleFeedQtyKg > 0) {
        const key = String(line.maleFormulation);
        restoreMap.set(key, Number(((restoreMap.get(key) || 0) + line.maleFeedQtyKg).toFixed(3)));
      }
    }
    for (const [fId, qty] of restoreMap.entries()) {
      await FarmStock.findOneAndUpdate(
        { farm: entry.farm, stockCategory: 'FINISHED_FEED', formulation: fId },
        { $inc: { currentQty: qty }, $set: { lastUpdatedBy: req.user._id } }
      );
    }

    // 1b. Restore FIFO FeedProductionBatch remaining balances
    for (const line of entry.shedEntries || []) {
      if (line.formulation && line.feedQtyKg > 0) {
        await restoreFeedBatches({
          farmId: entry.farm,
          formulationId: line.formulation,
          allocations: line.feedBatchAllocations,
          fallbackQtyKg: line.feedQtyKg,
        });
      }
      if (line.maleFormulation && line.maleFeedQtyKg > 0) {
        await restoreFeedBatches({
          farmId: entry.farm,
          formulationId: line.maleFormulation,
          allocations: line.maleFeedBatchAllocations,
          fallbackQtyKg: line.maleFeedQtyKg,
        });
      }
    }

    // 2. Subtract daily mortality back from Flock placements or unplaced pool
    const flock = await Flock.findById(entry.flock);
    if (flock) {
      recomputeFlockTotals(flock);
      const placementMap = new Map(
        (flock.placements || []).map((p) => [String(p.shed), p])
      );
      for (const line of entry.shedEntries || []) {
        if (!line.shed) {
          flock.unplacedDailyMortalityFemale = Math.max(
            0,
            (Number(flock.unplacedDailyMortalityFemale) || 0) - (Number(line.femaleMortality) || 0)
          );
          flock.unplacedDailyMortalityMale = Math.max(
            0,
            (Number(flock.unplacedDailyMortalityMale) || 0) - (Number(line.maleMortality) || 0)
          );
          continue;
        }
        const p = placementMap.get(String(line.shed));
        if (!p) continue;
        p.dailyMortalityFemale = Math.max(0, (Number(p.dailyMortalityFemale) || 0) - (Number(line.femaleMortality) || 0));
        p.dailyMortalityMale = Math.max(0, (Number(p.dailyMortalityMale) || 0) - (Number(line.maleMortality) || 0));
      }
      recomputeFlockTotals(flock);
      await flock.save();
    }

    entry.status = 'CANCELLED';
    await entry.save();

    if (flock) {
      await recalculateFlockEntryTimeline(flock._id, flock);
    }

    return res.json({
      success: true,
      message: `Entry ${entry.entryNumber} cancelled — feed stock and flock live birds restored.`,
      entry,
    });
  } catch (err) {
    console.error('Error cancelling daily flock shed entry:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}
