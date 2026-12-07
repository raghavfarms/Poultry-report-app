import mongoose from 'mongoose';
import Flock from '../models/Flock.js';
import Shed from '../models/Shed.js';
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
 * Validate placements[] rows, enforce shed ownership & capacity limits,
 * and return normalized placements + grand totals.
 */
async function validateAndProcessPlacements({
  farmId,
  placements,
  defaultPlacementDate,
  excludeFlockId = null,
  checkCapacity = true,
}) {
  if (!Array.isArray(placements) || placements.length === 0) {
    return { error: 'At least one shed placement is required.', status: 400 };
  }

  // Check duplicate sheds in the same request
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

  // Calculate birds already occupying these sheds in OTHER Active flocks
  const activeFilter = {
    farm: farmId,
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
      occupiedByShed.set(sid, (occupiedByShed.get(sid) || 0) + (Number(p.totalBirds) || 0));
    }
  }

  let totalFemaleBirds = 0;
  let totalMaleBirds = 0;
  let totalBirds = 0;
  const processedPlacements = [];

  for (const row of placements) {
    const sid = String(row.shed);
    const shedDoc = shedMap.get(sid);
    if (!shedDoc) {
      return { error: 'One of the selected sheds was not found.', status: 404 };
    }
    if (String(shedDoc.farm) !== String(farmId)) {
      return { error: `Shed "${shedDoc.name}" does not belong to the selected farm.`, status: 400 };
    }
    if (shedDoc.active === false) {
      return { error: `Shed "${shedDoc.name}" is inactive and cannot accept placements.`, status: 400 };
    }

    const female = Math.max(0, Number(row.femaleBirds) || 0);
    const male = Math.max(0, Number(row.maleBirds) || 0);
    const rowTotal = female + male;

    if (rowTotal <= 0) {
      return {
        error: `Shed "${shedDoc.name}" must have at least 1 bird (Female or Male).`,
        status: 400,
      };
    }

    if (checkCapacity) {
      const alreadyOccupied = occupiedByShed.get(sid) || 0;
      const shedCap = Number(shedDoc.capacity) || 0;
      const remaining = Math.max(0, shedCap - alreadyOccupied);
      if (rowTotal > remaining) {
        return {
          error: `Shed "${shedDoc.name}" capacity exceeded: placing ${rowTotal.toLocaleString()} birds, but only ${remaining.toLocaleString()} of ${shedCap.toLocaleString()} capacity is available.`,
          status: 400,
        };
      }
    }

    totalFemaleBirds += female;
    totalMaleBirds += male;
    totalBirds += rowTotal;

    processedPlacements.push({
      shed: shedDoc._id,
      placementDate: row.placementDate ? new Date(row.placementDate) : defaultPlacementDate,
      femaleBirds: female,
      maleBirds: male,
      totalBirds: rowTotal,
      notes: row.notes?.trim() || '',
    });
  }

  return {
    processedPlacements,
    totalFemaleBirds,
    totalMaleBirds,
    totalBirds,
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
      stage = '',
      placements = [],
      notes = '',
      status = 'Active',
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

    const parsedPlacementDate = placementDate ? new Date(placementDate) : new Date();
    const validStatus = VALID_STATUSES.includes(status) ? status : 'Active';

    const validation = await validateAndProcessPlacements({
      farmId: resolvedFarmId,
      placements,
      defaultPlacementDate: parsedPlacementDate,
      checkCapacity: validStatus === 'Active',
    });

    if (validation.error) {
      return res.status(validation.status).json({ success: false, message: validation.error });
    }

    let finalCode = code ? code.trim().toUpperCase() : '';
    if (!finalCode) {
      finalCode = await generateNextFlockCode(resolvedFarmId);
    } else if (await Flock.findOne({ farm: resolvedFarmId, code: finalCode })) {
      return res.status(409).json({
        success: false,
        message: `Flock code "${finalCode}" already exists in this farm.`,
      });
    }

    const flock = await Flock.create({
      code: finalCode,
      flockName: normalizedName,
      farm: resolvedFarmId,
      breed: breed?.trim() || '',
      placementDate: parsedPlacementDate,
      stage: typeof stage === 'string' ? stage.trim() : '',
      placements: validation.processedPlacements,
      totalFemaleBirds: validation.totalFemaleBirds,
      totalMaleBirds: validation.totalMaleBirds,
      totalBirds: validation.totalBirds,
      status: validStatus,
      notes: notes?.trim() || '',
      createdBy: req.user._id,
    });

    const populated = await Flock.findById(flock._id)
      .populate('farm', 'name code')
      .populate('placements.shed', 'code name capacity shedType')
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
      .populate('placements.shed', 'code name capacity shedType')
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
      .populate('placements.shed', 'code name capacity shedType')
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

    const { flockName, farm, breed, placementDate, stage, placements, notes, status } = req.body;

    const nextFarm = farm ? (await resolveFarmId(farm)) || flock.farm : flock.farm;
    const nextName =
      flockName && flockName.trim() ? flockName.trim().replace(/\s+/g, ' ') : flock.flockName;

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

    const nextPlacementDate = placementDate ? new Date(placementDate) : flock.placementDate;
    const nextStatus = status && VALID_STATUSES.includes(status) ? status : flock.status;

    if (placements !== undefined) {
      const validation = await validateAndProcessPlacements({
        farmId: nextFarm,
        placements,
        defaultPlacementDate: nextPlacementDate,
        excludeFlockId: flock._id,
        checkCapacity: nextStatus === 'Active',
      });
      if (validation.error) {
        return res.status(validation.status).json({ success: false, message: validation.error });
      }
      flock.placements = validation.processedPlacements;
      flock.totalFemaleBirds = validation.totalFemaleBirds;
      flock.totalMaleBirds = validation.totalMaleBirds;
      flock.totalBirds = validation.totalBirds;
    }

    flock.flockName = nextName;
    flock.farm = nextFarm;
    if (breed !== undefined) flock.breed = breed.trim();
    flock.placementDate = nextPlacementDate;
    if (stage !== undefined) flock.stage = typeof stage === 'string' ? stage.trim() : '';
    flock.status = nextStatus;
    if (notes !== undefined) flock.notes = notes.trim();

    await flock.save();

    const populated = await Flock.findById(flock._id)
      .populate('farm', 'name code')
      .populate('placements.shed', 'code name capacity shedType')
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

    // If re-activating a flock, verify shed capacities are still available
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
    await flock.save();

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
