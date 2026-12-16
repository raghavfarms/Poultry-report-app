import mongoose from 'mongoose';
import Flock from '../models/Flock.js';
import Shed from '../models/shed.js';
import Firm from '../../models/Firm.js';

const VALID_STATUSES = ['Active', 'Completed', 'Inactive'];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canManageFlocks(user) {
  return !user || ['admin', 'developer'].includes(user.role);
}

// Resolve Firm ObjectId from ObjectId or farm name ("Raghav" / "Sanjana")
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

// Generate next FLK-XXX code scoped to a specific farm
async function generateNextFlockCode(farmId) {
  let counter = (await Flock.countDocuments({ farm: farmId })) + 1;
  let code = `FLK-${String(counter).padStart(3, '0')}`;
  while (await Flock.findOne({ farm: farmId, code })) {
    counter++;
    code = `FLK-${String(counter).padStart(3, '0')}`;
  }
  return code;
}

/**
 * Validate placements[] rows, enforce shed ownership, mortality <= initial,
 * and capacity limits, and return normalized placements + grand totals.
 */
async function validateAndProcessPlacements({
  farmId,
  placements,
  defaultPlacementDate,
  excludeFlockId = null,
  checkCapacity = true,
  existingPlacements = [],
}) {
  if (!Array.isArray(placements) || placements.length === 0) {
    return { error: 'At least one shed placement is required.', status: 400 };
  }

  const seenShedIds = new Set();
  for (const row of placements) {
    if (!row.shed || !mongoose.Types.ObjectId.isValid(row.shed)) {
      return { error: 'Each placement row must select a valid Shed.', status: 400 };
    }
    const sid = String(row.shed);
    if (seenShedIds.has(sid)) {
      return { error: 'Duplicate shed selected. Combine birds into one row per shed.', status: 400 };
    }
    seenShedIds.add(sid);
  }

  const shedIds = Array.from(seenShedIds);
  const shedDocs = await Shed.find({ _id: { $in: shedIds } }).lean();
  const shedMap = new Map(shedDocs.map((s) => [String(s._id), s]));

  // Birds already occupying these sheds in OTHER Active flocks (across all farms for inter-farm support)
  const activeFilter = {
    status: 'Active',
    'placements.shed': { $in: shedIds },
  };
  if (excludeFlockId) {
    activeFilter._id = { $ne: excludeFlockId };
  }
  const otherActiveFlocks = checkCapacity ? await Flock.find(activeFilter).lean() : [];
  const occupiedByShed = new Map();
  for (const fl of otherActiveFlocks) {
    for (const p of fl.placements || []) {
      const sid = String(p.shed);
      const count = p.liveTotal !== undefined ? Number(p.liveTotal) : Number(p.totalBirds) || 0;
      occupiedByShed.set(sid, (occupiedByShed.get(sid) || 0) + count);
    }
  }

  const existingByShed = new Map(
    (existingPlacements || []).map((p) => [String(p.shed?._id || p.shed), p])
  );

  let totalFemaleBirds = 0;
  let totalMaleBirds = 0;
  let totalBirds = 0;
  let openingMortalityFemale = 0;
  let openingMortalityMale = 0;
  let openingMortalityTotal = 0;
  let dailyMortalityFemale = 0;
  let dailyMortalityMale = 0;
  let dailyMortalityTotal = 0;
  let cumulativeMortalityFemale = 0;
  let cumulativeMortalityMale = 0;
  let cumulativeMortalityTotal = 0;
  let liveFemaleBirds = 0;
  let liveMaleBirds = 0;
  let liveTotalBirds = 0;
  const processedPlacements = [];

  for (const row of placements) {
    const sid = String(row.shed);
    const shedDoc = shedMap.get(sid);
    if (!shedDoc) {
      return { error: 'One of the selected sheds was not found.', status: 404 };
    }
    if (shedDoc.active === false) {
      return { error: `Shed "${shedDoc.name}" is inactive and cannot accept placements.`, status: 400 };
    }

    const female = Math.max(0, Number(row.femaleBirds) || 0);
    const male = Math.max(0, Number(row.maleBirds) || 0);
    const rowTotal = female + male;

    if (rowTotal <= 0) {
      return {
        error: `Shed "${shedDoc.name}" must have at least 1 initial bird (Female or Male).`,
        status: 400,
      };
    }

    const existingRow = existingByShed.get(sid);
    const openFemale = Math.max(0, Number(row.openingMortalityFemale ?? row.mortalityFemale) || 0);
    const openMale = Math.max(0, Number(row.openingMortalityMale ?? row.mortalityMale) || 0);
    const openTotal = openFemale + openMale;
    const dailyFemale = Math.max(0, Number(existingRow?.dailyMortalityFemale) || 0);
    const dailyMale = Math.max(0, Number(existingRow?.dailyMortalityMale) || 0);
    const dailyTotal = dailyFemale + dailyMale;
    const mortFemale = openFemale + dailyFemale;
    const mortMale = openMale + dailyMale;

    if (mortFemale > female) {
      return {
        error: `Shed "${shedDoc.name}": Cumulative female mortality (${mortFemale}) cannot exceed initial female birds (${female}).`,
        status: 400,
      };
    }
    if (mortMale > male) {
      return {
        error: `Shed "${shedDoc.name}": Cumulative male mortality (${mortMale}) cannot exceed initial male birds (${male}).`,
        status: 400,
      };
    }

    const mortTotal = mortFemale + mortMale;
    const liveF = female - mortFemale;
    const liveM = male - mortMale;
    const liveT = liveF + liveM;

    if (checkCapacity) {
      const alreadyOccupied = occupiedByShed.get(sid) || 0;
      const shedCap = Number(shedDoc.capacity) || 0;
      const remaining = Math.max(0, shedCap - alreadyOccupied);
      if (rowTotal > remaining) {
        return {
          error: `Shed "${shedDoc.name}" capacity exceeded: placing ${rowTotal.toLocaleString()} initial birds, but only ${remaining.toLocaleString()} of ${shedCap.toLocaleString()} capacity is available.`,
          status: 400,
        };
      }
    }

    totalFemaleBirds += female;
    totalMaleBirds += male;
    totalBirds += rowTotal;
    openingMortalityFemale += openFemale;
    openingMortalityMale += openMale;
    openingMortalityTotal += openTotal;
    dailyMortalityFemale += dailyFemale;
    dailyMortalityMale += dailyMale;
    dailyMortalityTotal += dailyTotal;
    cumulativeMortalityFemale += mortFemale;
    cumulativeMortalityMale += mortMale;
    cumulativeMortalityTotal += mortTotal;
    liveFemaleBirds += liveF;
    liveMaleBirds += liveM;
    liveTotalBirds += liveT;

    processedPlacements.push({
      shed: shedDoc._id,
      farm: shedDoc.farm,
      placementDate: row.placementDate ? new Date(row.placementDate) : defaultPlacementDate,
      femaleBirds: female,
      maleBirds: male,
      totalBirds: rowTotal,
      openingMortalityFemale: openFemale,
      openingMortalityMale: openMale,
      openingMortalityTotal: openTotal,
      dailyMortalityFemale: dailyFemale,
      dailyMortalityMale: dailyMale,
      dailyMortalityTotal: dailyTotal,
      mortalityFemale: mortFemale,
      mortalityMale: mortMale,
      mortalityTotal: mortTotal,
      liveFemale: liveF,
      liveMale: liveM,
      liveTotal: liveT,
      notes: row.notes?.trim() || '',
    });
  }

  return {
    processedPlacements,
    totalFemaleBirds,
    totalMaleBirds,
    totalBirds,
    openingMortalityFemale,
    openingMortalityMale,
    openingMortalityTotal,
    dailyMortalityFemale,
    dailyMortalityMale,
    dailyMortalityTotal,
    cumulativeMortalityFemale,
    cumulativeMortalityMale,
    cumulativeMortalityTotal,
    liveFemaleBirds,
    liveMaleBirds,
    liveTotalBirds,
  };
}

// 1. CREATE Flock & Multi-Placement
export async function createFlock(req, res) {
  try {
    if (!canManageFlocks(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage flocks.',
      });
    }

    const {
      code,
      flockName,
      farm,
      breed = '',
      placementDate,
      endDate,
      stage = '',
      placements = [],
      femaleBirds = 0,
      maleBirds = 0,
      openingMortalityFemale,
      openingMortalityMale,
      mortalityFemale = 0,
      mortalityMale = 0,
      notes = '',
      status = 'Active',
      isActive,
    } = req.body;

    if (!flockName || !flockName.trim()) {
      return res.status(400).json({ success: false, message: 'Flock name is required.' });
    }

    const resolvedFarmId = await resolveFarmId(farm);
    if (!resolvedFarmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm is required.' });
    }

    const normalizedName = flockName.trim().replace(/\s+/g, ' ');
    const duplicateName = await Flock.findOne({
      farm: resolvedFarmId,
      flockName: new RegExp(`^${escapeRegex(normalizedName)}$`, 'i'),
    });
    if (duplicateName) {
      return res.status(409).json({
        success: false,
        message: `Flock "${normalizedName}" already exists in this farm.`,
      });
    }

    const parsedStartDate = placementDate ? new Date(placementDate) : new Date();
    const parsedEndDate = endDate ? new Date(endDate) : null;
    if (parsedEndDate && parsedEndDate < parsedStartDate) {
      return res.status(400).json({
        success: false,
        message: 'End Date cannot be earlier than Start Date.',
      });
    }

    let validStatus = VALID_STATUSES.includes(status) ? status : 'Active';
    if (isActive === false && validStatus === 'Active') {
      validStatus = 'Inactive';
    }
    const activeBool = isActive !== undefined ? Boolean(isActive) : validStatus === 'Active';

    let validation;
    if (Array.isArray(placements) && placements.length > 0) {
      validation = await validateAndProcessPlacements({
        farmId: resolvedFarmId,
        placements,
        defaultPlacementDate: parsedStartDate,
        checkCapacity: validStatus === 'Active',
      });
      if (validation.error) {
        return res.status(validation.status).json({ success: false, message: validation.error });
      }
    } else {
      const f = Math.max(0, Number(femaleBirds) || 0);
      const m = Math.max(0, Number(maleBirds) || 0);
      const openF = Math.max(0, Number(openingMortalityFemale ?? mortalityFemale) || 0);
      const openM = Math.max(0, Number(openingMortalityMale ?? mortalityMale) || 0);
      if (f + m <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Initial birds (Female + Male) must be greater than 0.',
        });
      }
      if (openF > f || openM > m) {
        return res.status(400).json({
          success: false,
          message: 'Opening mortality cannot exceed initial birds.',
        });
      }
      validation = {
        processedPlacements: [],
        totalFemaleBirds: f,
        totalMaleBirds: m,
        totalBirds: f + m,
        openingMortalityFemale: openF,
        openingMortalityMale: openM,
        openingMortalityTotal: openF + openM,
        dailyMortalityFemale: 0,
        dailyMortalityMale: 0,
        dailyMortalityTotal: 0,
        cumulativeMortalityFemale: openF,
        cumulativeMortalityMale: openM,
        cumulativeMortalityTotal: openF + openM,
        liveFemaleBirds: f - openF,
        liveMaleBirds: m - openM,
        liveTotalBirds: f + m - (openF + openM),
      };
    }

    let finalCode = code ? code.trim().toUpperCase() : '';
    if (!finalCode) {
      finalCode = await generateNextFlockCode(resolvedFarmId);
    } else if (await Flock.findOne({ farm: resolvedFarmId, code: finalCode })) {
      return res.status(409).json({
        success: false,
        message: `Flock No "${finalCode}" already exists in this farm.`,
      });
    }

    const flock = await Flock.create({
      code: finalCode,
      flockName: normalizedName,
      farm: resolvedFarmId,
      breed: breed?.trim() || '',
      placementDate: parsedStartDate,
      endDate: parsedEndDate,
      stage: typeof stage === 'string' ? stage.trim() : '',
      placements: validation.processedPlacements,
      totalFemaleBirds: validation.totalFemaleBirds,
      totalMaleBirds: validation.totalMaleBirds,
      totalBirds: validation.totalBirds,
      openingMortalityFemale: validation.openingMortalityFemale,
      openingMortalityMale: validation.openingMortalityMale,
      openingMortalityTotal: validation.openingMortalityTotal,
      dailyMortalityFemale: validation.dailyMortalityFemale,
      dailyMortalityMale: validation.dailyMortalityMale,
      dailyMortalityTotal: validation.dailyMortalityTotal,
      cumulativeMortalityFemale: validation.cumulativeMortalityFemale,
      cumulativeMortalityMale: validation.cumulativeMortalityMale,
      cumulativeMortalityTotal: validation.cumulativeMortalityTotal,
      liveFemaleBirds: validation.liveFemaleBirds,
      liveMaleBirds: validation.liveMaleBirds,
      liveTotalBirds: validation.liveTotalBirds,
      isActive: activeBool,
      status: validStatus,
      notes: notes?.trim() || '',
      createdBy: req.user._id,
    });

    const populated = await Flock.findById(flock._id)
      .populate('farm', 'name code')
      .populate('placements.shed', 'code name capacity shedType farm')
      .populate('placements.farm', 'name code')
      .populate('parentFlock', 'code flockName')
      .populate('createdBy', 'name email')
      .lean();

    return res.status(201).json({
      success: true,
      message: 'Flock & placements created successfully.',
      flock: populated,
    });
  } catch (err) {
    console.error('Error creating flock:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 2. GET all Flocks (filter by farm, status, stage, search)
export async function getFlocks(req, res) {
  try {
    const { farm, status, stage, search } = req.query;
    const filter = {};

    if (farm && mongoose.Types.ObjectId.isValid(farm)) {
      filter.farm = farm;
    }
    if (status && status !== 'all' && VALID_STATUSES.includes(status)) {
      filter.status = status;
    }
    if (stage && stage !== 'All') {
      filter.stage = stage === 'None' ? '' : stage;
    }
    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      filter.$or = [
        { flockName: { $regex: q, $options: 'i' } },
        { code: { $regex: q, $options: 'i' } },
        { breed: { $regex: q, $options: 'i' } },
        { stage: { $regex: q, $options: 'i' } },
      ];
    }

    const flocks = await Flock.find(filter)
      .populate('farm', 'name code')
      .populate('placements.shed', 'code name capacity shedType farm')
      .populate('placements.farm', 'name code')
      .populate('parentFlock', 'code flockName')
      .populate('createdBy', 'name email')
      .sort({ placementDate: -1, createdAt: -1 })
      .lean();

    return res.json({ success: true, count: flocks.length, flocks });
  } catch (err) {
    console.error('Error fetching flocks:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 3. GET Flock by ID
export async function getFlockById(req, res) {
  try {
    const flock = await Flock.findById(req.params.id)
      .populate('farm', 'name code')
      .populate('placements.shed', 'code name capacity shedType farm')
      .populate('placements.farm', 'name code')
      .populate('parentFlock', 'code flockName')
      .populate('createdBy', 'name email')
      .lean();

    if (!flock) {
      return res.status(404).json({ success: false, message: 'Flock not found.' });
    }
    return res.json({ success: true, flock });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 4. UPDATE Flock & Multi-Placement
export async function updateFlock(req, res) {
  try {
    if (!canManageFlocks(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage flocks.',
      });
    }

    const flock = await Flock.findById(req.params.id);
    if (!flock) {
      return res.status(404).json({ success: false, message: 'Flock not found.' });
    }

    const {
      code,
      flockName,
      farm,
      breed,
      placementDate,
      endDate,
      stage,
      placements,
      femaleBirds,
      maleBirds,
      openingMortalityFemale,
      openingMortalityMale,
      mortalityFemale,
      mortalityMale,
      notes,
      status,
      isActive,
    } = req.body;

    const nextFarm = farm ? (await resolveFarmId(farm)) || flock.farm : flock.farm;
    const nextName =
      flockName && flockName.trim() ? flockName.trim().replace(/\s+/g, ' ') : flock.flockName;
    const nextCode = code && code.trim() ? code.trim().toUpperCase() : flock.code;

    if (String(nextFarm) !== String(flock.farm) || nextCode !== flock.code) {
      const dupCode = await Flock.findOne({
        _id: { $ne: flock._id },
        farm: nextFarm,
        code: nextCode,
      });
      if (dupCode) {
        return res.status(409).json({
          success: false,
          message: `Flock No "${nextCode}" already exists in this farm.`,
        });
      }
    }

    if (
      String(nextFarm) !== String(flock.farm) ||
      nextName.toLowerCase() !== flock.flockName.toLowerCase()
    ) {
      const duplicate = await Flock.findOne({
        _id: { $ne: flock._id },
        farm: nextFarm,
        flockName: new RegExp(`^${escapeRegex(nextName)}$`, 'i'),
      });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `Flock "${nextName}" already exists in this farm.`,
        });
      }
    }

    const nextStartDate = placementDate ? new Date(placementDate) : flock.placementDate;
    const nextEndDate = endDate === '' || endDate === null ? null : endDate ? new Date(endDate) : flock.endDate;
    if (nextEndDate && nextEndDate < nextStartDate) {
      return res.status(400).json({
        success: false,
        message: 'End Date cannot be earlier than Start Date.',
      });
    }

    let nextStatus = status && VALID_STATUSES.includes(status) ? status : flock.status;
    if (isActive === false && nextStatus === 'Active') {
      nextStatus = 'Inactive';
    } else if (isActive === true && nextStatus === 'Inactive') {
      nextStatus = 'Active';
    }
    const nextIsActive = isActive !== undefined ? Boolean(isActive) : nextStatus === 'Active';

    if (Array.isArray(placements) && placements.length > 0) {
      const validation = await validateAndProcessPlacements({
        farmId: nextFarm,
        placements,
        defaultPlacementDate: nextStartDate,
        excludeFlockId: flock._id,
        checkCapacity: nextStatus === 'Active',
        existingPlacements: flock.placements,
      });
      if (validation.error) {
        return res.status(validation.status).json({ success: false, message: validation.error });
      }
      flock.placements = validation.processedPlacements;
      flock.totalFemaleBirds = validation.totalFemaleBirds;
      flock.totalMaleBirds = validation.totalMaleBirds;
      flock.totalBirds = validation.totalBirds;
      flock.openingMortalityFemale = validation.openingMortalityFemale;
      flock.openingMortalityMale = validation.openingMortalityMale;
      flock.openingMortalityTotal = validation.openingMortalityTotal;
      flock.dailyMortalityFemale = validation.dailyMortalityFemale;
      flock.dailyMortalityMale = validation.dailyMortalityMale;
      flock.dailyMortalityTotal = validation.dailyMortalityTotal;
      flock.cumulativeMortalityFemale = validation.cumulativeMortalityFemale;
      flock.cumulativeMortalityMale = validation.cumulativeMortalityMale;
      flock.cumulativeMortalityTotal = validation.cumulativeMortalityTotal;
      flock.liveFemaleBirds = validation.liveFemaleBirds;
      flock.liveMaleBirds = validation.liveMaleBirds;
      flock.liveTotalBirds = validation.liveTotalBirds;
    } else if (
      femaleBirds !== undefined ||
      maleBirds !== undefined ||
      openingMortalityFemale !== undefined ||
      openingMortalityMale !== undefined ||
      mortalityFemale !== undefined ||
      mortalityMale !== undefined
    ) {
      const f = femaleBirds !== undefined ? Math.max(0, Number(femaleBirds) || 0) : flock.totalFemaleBirds || 0;
      const m = maleBirds !== undefined ? Math.max(0, Number(maleBirds) || 0) : flock.totalMaleBirds || 0;
      const df = Math.max(0, Number(flock.dailyMortalityFemale) || 0);
      const dm = Math.max(0, Number(flock.dailyMortalityMale) || 0);
      const fallbackOpenF =
        flock.openingMortalityFemale !== undefined
          ? Number(flock.openingMortalityFemale) || 0
          : Math.max(0, (Number(flock.cumulativeMortalityFemale) || 0) - df);
      const fallbackOpenM =
        flock.openingMortalityMale !== undefined
          ? Number(flock.openingMortalityMale) || 0
          : Math.max(0, (Number(flock.cumulativeMortalityMale) || 0) - dm);
      const openF =
        openingMortalityFemale !== undefined
          ? Math.max(0, Number(openingMortalityFemale) || 0)
          : mortalityFemale !== undefined
            ? Math.max(0, Number(mortalityFemale) || 0)
            : fallbackOpenF;
      const openM =
        openingMortalityMale !== undefined
          ? Math.max(0, Number(openingMortalityMale) || 0)
          : mortalityMale !== undefined
            ? Math.max(0, Number(mortalityMale) || 0)
            : fallbackOpenM;
      const mf = openF + df;
      const mm = openM + dm;
      if (f + m <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Initial birds (Female + Male) must be greater than 0.',
        });
      }
      if (mf > f || mm > m) {
        return res.status(400).json({
          success: false,
          message: 'Cumulative mortality cannot exceed initial birds.',
        });
      }
      flock.placements = [];
      flock.totalFemaleBirds = f;
      flock.totalMaleBirds = m;
      flock.totalBirds = f + m;
      flock.openingMortalityFemale = openF;
      flock.openingMortalityMale = openM;
      flock.openingMortalityTotal = openF + openM;
      flock.dailyMortalityFemale = df;
      flock.dailyMortalityMale = dm;
      flock.dailyMortalityTotal = df + dm;
      flock.cumulativeMortalityFemale = mf;
      flock.cumulativeMortalityMale = mm;
      flock.cumulativeMortalityTotal = mf + mm;
      flock.liveFemaleBirds = f - mf;
      flock.liveMaleBirds = m - mm;
      flock.liveTotalBirds = f + m - (mf + mm);
    }

    flock.code = nextCode;
    flock.flockName = nextName;
    flock.farm = nextFarm;
    if (breed !== undefined) flock.breed = breed.trim();
    flock.placementDate = nextStartDate;
    flock.endDate = nextEndDate;
    if (stage !== undefined) flock.stage = typeof stage === 'string' ? stage.trim() : '';
    flock.status = nextStatus;
    flock.isActive = nextIsActive;
    if (notes !== undefined) flock.notes = notes.trim();

    await flock.save();

    if (flock.parentFlock && flock.endDate) {
      await Flock.findByIdAndUpdate(flock.parentFlock, { $set: { endDate: flock.endDate } });
    }

    const populated = await Flock.findById(flock._id)
      .populate('farm', 'name code')
      .populate('placements.shed', 'code name capacity shedType farm')
      .populate('placements.farm', 'name code')
      .populate('parentFlock', 'code flockName')
      .populate('createdBy', 'name email')
      .lean();

    return res.json({
      success: true,
      message: 'Flock updated successfully.',
      flock: populated,
    });
  } catch (err) {
    console.error('Error updating flock:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 5. UPDATE Flock Status (Active / Completed / Inactive)
export async function updateFlockStatus(req, res) {
  try {
    if (!canManageFlocks(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage flocks.',
      });
    }

    const flock = await Flock.findById(req.params.id);
    if (!flock) {
      return res.status(404).json({ success: false, message: 'Flock not found.' });
    }

    const requestedStatus = req.body?.status;
    const nextStatus =
      requestedStatus && VALID_STATUSES.includes(requestedStatus)
        ? requestedStatus
        : flock.status === 'Active'
          ? 'Inactive'
          : 'Active';

    if (nextStatus === 'Active' && flock.status !== 'Active') {
      const validation = await validateAndProcessPlacements({
        farmId: flock.farm,
        placements: flock.placements,
        defaultPlacementDate: flock.placementDate,
        excludeFlockId: flock._id,
        checkCapacity: true,
      });
      if (validation.error) {
        return res.status(validation.status).json({ success: false, message: validation.error });
      }
    }

    flock.status = nextStatus;
    flock.isActive = nextStatus === 'Active';
    if (nextStatus === 'Completed' && !flock.endDate) {
      flock.endDate = new Date();
    }
    await flock.save();

    if (nextStatus === 'Completed' && flock.parentFlock && flock.endDate) {
      await Flock.findByIdAndUpdate(flock.parentFlock, { $set: { endDate: flock.endDate } });
    }

    return res.json({
      success: true,
      message: `Flock marked as ${nextStatus}.`,
      flock,
    });
  } catch (err) {
    console.error('Error updating flock status:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 6. SHIFT BR -> BP (Convert / Split BR Flock into Multiple Sheds & Inter-Farm)
export async function shiftBrToBp(req, res) {
  try {
    if (!canManageFlocks(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can shift flocks.',
      });
    }

    const sourceFlock = await Flock.findById(req.params.id);
    if (!sourceFlock) {
      return res.status(404).json({ success: false, message: 'Source BR flock not found.' });
    }

    const {
      bpCode,
      bpFlockName,
      shiftDate,
      stage = 'Laying',
      placements = [],
      closeSourceFlock = true,
    } = req.body;

    if (!bpFlockName || !bpFlockName.trim()) {
      return res.status(400).json({ success: false, message: 'BP Flock Name is required.' });
    }

    const parsedShiftDate = shiftDate ? new Date(shiftDate) : new Date();
    const targetFarmId = sourceFlock.farm;

    const normalizedName = bpFlockName.trim().replace(/\s+/g, ' ');
    const duplicateName = await Flock.findOne({
      farm: targetFarmId,
      flockName: new RegExp(`^${escapeRegex(normalizedName)}$`, 'i'),
    });
    if (duplicateName) {
      return res.status(409).json({
        success: false,
        message: `Flock "${normalizedName}" already exists in this farm.`,
      });
    }

    const validation = await validateAndProcessPlacements({
      farmId: targetFarmId,
      placements,
      defaultPlacementDate: parsedShiftDate,
      excludeFlockId: closeSourceFlock ? sourceFlock._id : null,
      checkCapacity: true,
    });
    if (validation.error) {
      return res.status(validation.status).json({ success: false, message: validation.error });
    }

    // Validate shifted birds <= live birds in source BR flock
    const availFemale =
      sourceFlock.liveFemaleBirds !== undefined
        ? Number(sourceFlock.liveFemaleBirds)
        : Math.max(0, (Number(sourceFlock.totalFemaleBirds) || 0) - (Number(sourceFlock.cumulativeMortalityFemale) || 0));
    const availMale =
      sourceFlock.liveMaleBirds !== undefined
        ? Number(sourceFlock.liveMaleBirds)
        : Math.max(0, (Number(sourceFlock.totalMaleBirds) || 0) - (Number(sourceFlock.cumulativeMortalityMale) || 0));

    if (validation.totalFemaleBirds > availFemale) {
      return res.status(400).json({
        success: false,
        message: `Shifted Female birds (${validation.totalFemaleBirds.toLocaleString()}) exceed available BR live females (${availFemale.toLocaleString()}).`,
      });
    }
    if (validation.totalMaleBirds > availMale) {
      return res.status(400).json({
        success: false,
        message: `Shifted Male birds (${validation.totalMaleBirds.toLocaleString()}) exceed available BR live males (${availMale.toLocaleString()}).`,
      });
    }

    let finalCode = bpCode ? bpCode.trim().toUpperCase() : '';
    if (!finalCode) {
      finalCode = await generateNextFlockCode(targetFarmId);
    } else if (await Flock.findOne({ farm: targetFarmId, code: finalCode })) {
      return res.status(409).json({
        success: false,
        message: `Flock No "${finalCode}" already exists in this farm.`,
      });
    }

    const bpFlock = await Flock.create({
      code: finalCode,
      flockName: normalizedName,
      farm: targetFarmId,
      placementDate: parsedShiftDate,
      endDate: null,
      stage: typeof stage === 'string' ? stage.trim() : 'Laying',
      placements: validation.processedPlacements,
      totalFemaleBirds: validation.totalFemaleBirds,
      totalMaleBirds: validation.totalMaleBirds,
      totalBirds: validation.totalBirds,
      openingMortalityFemale: validation.openingMortalityFemale,
      openingMortalityMale: validation.openingMortalityMale,
      openingMortalityTotal: validation.openingMortalityTotal,
      dailyMortalityFemale: validation.dailyMortalityFemale,
      dailyMortalityMale: validation.dailyMortalityMale,
      dailyMortalityTotal: validation.dailyMortalityTotal,
      cumulativeMortalityFemale: validation.cumulativeMortalityFemale,
      cumulativeMortalityMale: validation.cumulativeMortalityMale,
      cumulativeMortalityTotal: validation.cumulativeMortalityTotal,
      liveFemaleBirds: validation.liveFemaleBirds,
      liveMaleBirds: validation.liveMaleBirds,
      liveTotalBirds: validation.liveTotalBirds,
      isActive: true,
      status: 'Active',
      parentFlock: sourceFlock._id,
      createdBy: req.user._id,
    });

    if (closeSourceFlock) {
      sourceFlock.status = 'Completed';
      sourceFlock.isActive = false;
      // Keep endDate null until the whole flock (BR + BP) is completed
      await sourceFlock.save();
    }

    const populated = await Flock.findById(bpFlock._id)
      .populate('farm', 'name code')
      .populate('placements.shed', 'code name capacity shedType farm')
      .populate('placements.farm', 'name code')
      .populate('parentFlock', 'code flockName')
      .populate('createdBy', 'name email')
      .lean();

    return res.status(201).json({
      success: true,
      message: `Shifted ${validation.totalBirds.toLocaleString()} birds to BP flock "${normalizedName}"!`,
      bpFlock: populated,
      sourceFlock,
    });
  } catch (err) {
    console.error('Error shifting BR to BP:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 7. DELETE Flock
export async function deleteFlock(req, res) {
  try {
    if (!canManageFlocks(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can delete flocks.',
      });
    }

    const flock = await Flock.findById(req.params.id);
    if (!flock) {
      return res.status(404).json({ success: false, message: 'Flock not found.' });
    }

    await Flock.updateMany({ parentFlock: flock._id }, { $set: { parentFlock: null } });
    await Flock.findByIdAndDelete(flock._id);

    return res.json({
      success: true,
      message: `Flock "${flock.flockName}" deleted successfully.`,
    });
  } catch (err) {
    console.error('Error deleting flock:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}
