import mongoose from 'mongoose';
import DailyFlockShedEntry from '../models/DailyFlockShedEntry.js';
import Flock from '../models/Flock.js';
import FarmStock from '../models/FarmStock.js';
import FeedFormulation from '../models/FeedFormulation.js';
import Firm from '../../models/Firm.js';
import { recomputeFlockTotals } from './flockController.js';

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

async function getNextFlockEntryNumber() {
  const last = await DailyFlockShedEntry.findOne({ entryNumber: /^DFS-\d+$/ })
    .sort({ createdAt: -1 })
    .select('entryNumber')
    .lean();

  if (!last?.entryNumber) return 'DFS-0001';

  const lastNum = parseInt(last.entryNumber.replace('DFS-', ''), 10);
  const nextNum = (Number.isNaN(lastNum) ? 0 : lastNum) + 1;
  return `DFS-${String(nextNum).padStart(4, '0')}`;
}

// Uses shared recomputeFlockTotals from flockController.js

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

    const uLiveF = Math.max(
      0,
      (Number(flock.unplacedFemaleBirds) || 0) -
        (Number(flock.unplacedOpeningMortalityFemale) || 0) -
        (Number(flock.unplacedDailyMortalityFemale) || 0) -
        (Number(flock.unplacedShiftedOutFemale) || 0)
    );
    const uLiveM = Math.max(
      0,
      (Number(flock.unplacedMaleBirds) || 0) -
        (Number(flock.unplacedOpeningMortalityMale) || 0) -
        (Number(flock.unplacedDailyMortalityMale) || 0) -
        (Number(flock.unplacedShiftedOutMale) || 0)
    );

    const parsedLines = [];
    const feedNeededByFormulation = new Map();

    for (const row of shedEntries) {
      const rawShed = String(row.shed || '').trim();
      const isUnplaced = !rawShed || rawShed === 'UNPLACED';
      const shedId = isUnplaced ? null : rawShed;
      const feedQtyKg = Number(row.feedQtyKg) || 0;
      const maleFeedQtyKg = Number(row.maleFeedQtyKg) || 0;
      const femMort = Number(row.femaleMortality) || 0;
      const maleMort = Number(row.maleMortality) || 0;

      if (feedQtyKg === 0 && maleFeedQtyKg === 0 && femMort === 0 && maleMort === 0) continue;

      if (isUnplaced) {
        if ((flock.placements || []).length > 0 && uLiveF + uLiveM <= 0) {
          return res.status(400).json({
            success: false,
            message: 'Select a shed assigned to this Flock (no unplaced birds remaining).',
          });
        }
      } else if (!mongoose.Types.ObjectId.isValid(shedId) || !placementMap.has(shedId)) {
        return res.status(400).json({
          success: false,
          message: 'Each entry must belong to a shed assigned to the selected Flock.',
        });
      }

      if (feedQtyKg < 0 || maleFeedQtyKg < 0 || femMort < 0 || maleMort < 0) {
        return res.status(400).json({
          success: false,
          message: 'Feed quantity and mortality cannot be negative.',
        });
      }
      if (!Number.isInteger(femMort) || !Number.isInteger(maleMort)) {
        return res.status(400).json({
          success: false,
          message: 'Mortality counts must be whole numbers.',
        });
      }

      const placement = shedId ? placementMap.get(shedId) : null;
      const shedLabel = isUnplaced
        ? row.shedName || 'Brooding / Whole Flock'
        : placement.shed?.name || row.shedName || 'Shed';
      const availLiveF = isUnplaced ? uLiveF : Number(placement.liveFemale) || 0;
      const availLiveM = isUnplaced ? uLiveM : Number(placement.liveMale) || 0;

      if (femMort > availLiveF) {
        return res.status(400).json({
          success: false,
          message: `${shedLabel}: Female mortality (${femMort}) exceeds live females (${availLiveF}).`,
        });
      }
      if (maleMort > availLiveM) {
        return res.status(400).json({
          success: false,
          message: `${shedLabel}: Male mortality (${maleMort}) exceeds live males (${availLiveM}).`,
        });
      }

      let formulationId = null;
      if (feedQtyKg > 0) {
        if (!row.formulationId || !mongoose.Types.ObjectId.isValid(row.formulationId)) {
          return res.status(400).json({
            success: false,
            message: `${shedLabel}: Select a Prepared Feed when issuing ${feedQtyKg} kg feed.`,
          });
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
          return res.status(400).json({
            success: false,
            message: `${shedLabel}: Select a Male Feed when issuing ${maleFeedQtyKg} kg male feed.`,
          });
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
      return res.status(400).json({
        success: false,
        message: 'Enter feed quantity or mortality for at least one shed.',
      });
    }

    // 1. Pre-check FINISHED_FEED stock for all requested formulations
    const formulationIds = Array.from(feedNeededByFormulation.keys());
    const formulationDocs = formulationIds.length
      ? await FeedFormulation.find({ _id: { $in: formulationIds } }).select('feedName').lean()
      : [];
    const formNameMap = new Map(formulationDocs.map((f) => [String(f._id), f.feedName]));

    if (formulationIds.length > 0) {
      const stocks = await FarmStock.find({
        farm: farmId,
        stockCategory: 'FINISHED_FEED',
        formulation: { $in: formulationIds },
      })
        .select('formulation currentQty')
        .lean();
      const stockMap = new Map(stocks.map((s) => [String(s.formulation), Number(s.currentQty) || 0]));

      for (const [fId, needed] of feedNeededByFormulation.entries()) {
        const avail = stockMap.get(fId) || 0;
        if (avail + 0.0001 < needed) {
          const fname = formNameMap.get(fId) || 'Prepared Feed';
          return res.status(400).json({
            success: false,
            message: `Insufficient Prepared Feed "${fname}" (need ${needed} kg, available ${avail} kg). Produce feed first.`,
          });
        }
      }

      // 2. Atomically deduct FINISHED_FEED from FarmStock (with rollback on concurrent conflict)
      const deductedFeeds = [];
      for (const [fId, needed] of feedNeededByFormulation.entries()) {
        const deducted = await FarmStock.findOneAndUpdate(
          {
            farm: farmId,
            stockCategory: 'FINISHED_FEED',
            formulation: fId,
            currentQty: { $gte: needed },
          },
          {
            $inc: { currentQty: -needed },
            $set: { lastUpdatedBy: req.user._id },
          },
          { new: true }
        );
        if (!deducted) {
          for (const prev of deductedFeeds) {
            await FarmStock.findOneAndUpdate(
              { farm: farmId, stockCategory: 'FINISHED_FEED', formulation: prev.fId },
              { $inc: { currentQty: prev.needed }, $set: { lastUpdatedBy: req.user._id } }
            );
          }
          return res.status(400).json({
            success: false,
            message: `Concurrent stock change for "${formNameMap.get(fId) || 'Prepared Feed'}". Please retry.`,
          });
        }
        deductedFeeds.push({ fId, needed });
      }
    }

    // 3. Apply Daily Mortality to Flock placements (or unplaced pool) & recompute live birds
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

    const unplacedLiveAfter = Math.max(
      0,
      (Number(flock.unplacedFemaleBirds) || 0) -
        (Number(flock.unplacedOpeningMortalityFemale) || 0) -
        (Number(flock.unplacedDailyMortalityFemale) || 0) -
        (Number(flock.unplacedShiftedOutFemale) || 0) +
        ((Number(flock.unplacedMaleBirds) || 0) -
          (Number(flock.unplacedOpeningMortalityMale) || 0) -
          (Number(flock.unplacedDailyMortalityMale) || 0) -
          (Number(flock.unplacedShiftedOutMale) || 0))
    );

    // 4. Build snapshots & save DailyFlockShedEntry
    const finalShedEntries = parsedLines.map((line) => {
      const p = line.shedId ? placementMap.get(line.shedId) : null;
      return {
        shed: line.shedId || null,
        shedName: line.shedName,
        formulation: line.formulationId,
        feedName: line.formulationId ? formNameMap.get(line.formulationId) || '' : '',
        feedQtyKg: line.feedQtyKg,
        maleFormulation: line.maleFormulationId,
        maleFeedName: line.maleFormulationId ? formNameMap.get(line.maleFormulationId) || '' : '',
        maleFeedQtyKg: line.maleFeedQtyKg,
        femaleMortality: line.femaleMortality,
        maleMortality: line.maleMortality,
        totalMortality: line.femaleMortality + line.maleMortality,
        liveBirdsAfter: p ? Number(p.liveTotal) || 0 : unplacedLiveAfter,
      };
    });

    const totalFeedKg = Number(
      finalShedEntries.reduce((s, r) => s + r.feedQtyKg + r.maleFeedQtyKg, 0).toFixed(3)
    );
    const totalFemaleMortality = finalShedEntries.reduce((s, r) => s + r.femaleMortality, 0);
    const totalMaleMortality = finalShedEntries.reduce((s, r) => s + r.maleMortality, 0);
    const totalMortality = totalFemaleMortality + totalMaleMortality;

    const entryNumber = await getNextFlockEntryNumber();
    const created = await DailyFlockShedEntry.create({
      entryNumber,
      entryDate: entryDate ? String(entryDate).slice(0, 10) : new Date().toISOString().slice(0, 10),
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

    const populated = await DailyFlockShedEntry.findById(created._id)
      .populate('farm', 'name code')
      .populate('flock', 'code flockName liveTotalBirds')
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

// 2. GET Daily Flock Shed Entries
// GET /api/feed-med-raw/flock-entries
export async function getDailyFlockShedEntries(req, res) {
  try {
    const { farm, flockId, entryDate, fromDate, toDate, status } = req.query;
    const filter = {};

    if (farm && mongoose.Types.ObjectId.isValid(farm)) {
      filter.farm = farm;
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

    const entries = await DailyFlockShedEntry.find(filter)
      .populate('farm', 'name code')
      .populate('flock', 'code flockName liveTotalBirds')
      .populate('createdBy', 'name email')
      .sort({ entryDate: -1, createdAt: -1 })
      .lean();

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
