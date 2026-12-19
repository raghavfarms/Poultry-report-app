import mongoose from 'mongoose';
import Shed from '../models/shed.js';
import Firm from '../../models/Firm.js';

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canManageSheds(user) {
  return !user || ['admin', 'developer'].includes(user.role);
}

// Generate next SHD-XXX code scoped to a specific farm
async function generateNextShedCode(farmId) {
  let counter = (await Shed.countDocuments({ farm: farmId })) + 1;
  let code = `SHD-${String(counter).padStart(3, '0')}`;
  while (await Shed.findOne({ farm: farmId, code })) {
    counter++;
    code = `SHD-${String(counter).padStart(3, '0')}`;
  }
  return code;
}  

// Helper: Resolve farmId from ObjectId or farm name ("Raghav" / "Sanjana")
async function resolveFarmId(farmInput) {
  if (!farmInput) return null;
  if (mongoose.Types.ObjectId.isValid(farmInput)) {
    const exists = await Firm.exists({ _id: farmInput });
    if (exists) return farmInput; 
  }
  const key = String(farmInput).trim();
  if (!key) return null;
  const firm = await Firm.findOne({
    name: new RegExp(escapeRegex(key), 'i'),
  })
    .select('_id')
    .lean();
  return firm?._id || null;
}

// 1. CREATE Shed
export async function createShed(req, res) {
  try {
    if (!canManageSheds(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage sheds.',
      });
    }

    const {
      code,
      name,
      farm,
      shedType = '',
      femaleCapacity = 0,
      maleCapacity = 0,
      capacity,
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Shed name is required.' });
    }

    const resolvedFarmId = await resolveFarmId(farm);
    if (!resolvedFarmId) {
      return res.status(400).json({ success: false, message: 'Valid Farm (Raghav or Sanjana) is required.' });
    }

    const normalizedName = name.trim().replace(/\s+/g, ' ');

    const duplicateName = await Shed.findOne({
      farm: resolvedFarmId,
      name: new RegExp(`^${escapeRegex(normalizedName)}$`, 'i'),
    });
    if (duplicateName) {
      return res.status(409).json({
        success: false,
        message: `Shed "${normalizedName}" already exists in this farm.`,
      });
    }

    let finalCode = code ? code.trim().toUpperCase() : '';
    if (!finalCode) {
      finalCode = await generateNextShedCode(resolvedFarmId);
    } else {
      const duplicateCode = await Shed.findOne({ farm: resolvedFarmId, code: finalCode });
      if (duplicateCode) {
        return res.status(409).json({
          success: false,
          message: `Shed code "${finalCode}" already exists in this farm.`,
        });
      }
    }

    const female = Math.max(0, Number(femaleCapacity) || 0);
    const male = Math.max(0, Number(maleCapacity) || 0);
    const totalBirds = female + male;
    const totalCapacity = Math.max(0, Number(capacity) || 0);

    if (totalBirds > totalCapacity) {
      return res.status(400).json({
        success: false,
        message: `Total birds (${totalBirds.toLocaleString()}) cannot exceed Total Capacity (${totalCapacity.toLocaleString()}).`,
      });
    }

    const shed = await Shed.create({
      code: finalCode,
      name: normalizedName,
      farm: resolvedFarmId,
      shedType: typeof shedType === 'string' ? shedType.trim() : '',
      femaleCapacity: female,
      maleCapacity: male,
      totalBirds,
      capacity: totalCapacity,
      createdBy: req.user._id,
    });

    const populated = await Shed.findById(shed._id)
      .populate('farm', 'name code')
      .populate('createdBy', 'name email')
      .lean();

    return res.status(201).json({
      success: true,
      message: 'Shed created successfully.',
      shed: populated,
    });
  } catch (err) {
    console.error('Error creating shed:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 2. GET all Sheds (filter by farm, shedType, search, includeInactive)
export async function getSheds(req, res) {
  try {
    const { farm, shedType, search, includeInactive } = req.query;
    const filter = {};

    if (farm && mongoose.Types.ObjectId.isValid(farm)) {
      filter.farm = farm;
    }
    if (shedType && shedType !== 'All') {
      filter.shedType = shedType;
    }
    if (includeInactive !== 'true') {
      filter.active = true;
    }
    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      filter.$or = [
        { name: { $regex: q, $options: 'i' } },
        { code: { $regex: q, $options: 'i' } },
        { shedType: { $regex: q, $options: 'i' } },
      ];
    }

    const sheds = await Shed.find(filter)
      .populate('farm', 'name code')
      .populate('createdBy', 'name email')
      .sort({ name: 1 })
      .lean();

    return res.json({ success: true, count: sheds.length, sheds });
  } catch (err) {
    console.error('Error fetching sheds:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 3. GET Shed by ID
export async function getShedById(req, res) {
  try {
    const shed = await Shed.findById(req.params.id)
      .populate('farm', 'name code')
      .populate('createdBy', 'name email')
      .lean();

    if (!shed) {
      return res.status(404).json({ success: false, message: 'Shed not found.' });
    }
    return res.json({ success: true, shed });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 4. UPDATE Shed
export async function updateShed(req, res) {
  try {
    if (!canManageSheds(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage sheds.',
      });
    }

    const { name, farm, shedType, femaleCapacity, maleCapacity, capacity } = req.body;
    const shed = await Shed.findById(req.params.id);
    if (!shed) {
      return res.status(404).json({ success: false, message: 'Shed not found.' });
    }

    const nextFarm = farm && mongoose.Types.ObjectId.isValid(farm) ? farm : shed.farm;
    const nextName = name && name.trim() ? name.trim().replace(/\s+/g, ' ') : shed.name;

    if (String(nextFarm) !== String(shed.farm) || nextName.toLowerCase() !== shed.name.toLowerCase()) {
      const duplicate = await Shed.findOne({
        _id: { $ne: shed._id },
        farm: nextFarm,
        name: new RegExp(`^${escapeRegex(nextName)}$`, 'i'),
      });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `Shed "${nextName}" already exists in this farm.`,
        });
      }
    }

    shed.name = nextName;
    shed.farm = nextFarm;
    if (shedType !== undefined) {
      shed.shedType = typeof shedType === 'string' ? shedType.trim() : '';
    }

    const nextFemale =
      femaleCapacity !== undefined ? Math.max(0, Number(femaleCapacity) || 0) : shed.femaleCapacity || 0;
    const nextMale =
      maleCapacity !== undefined ? Math.max(0, Number(maleCapacity) || 0) : shed.maleCapacity || 0;

    shed.femaleCapacity = nextFemale;
    shed.maleCapacity = nextMale;
    shed.totalBirds = nextFemale + nextMale;
    if (capacity !== undefined) {
      shed.capacity = Math.max(0, Number(capacity) || 0);
    }

    if (shed.totalBirds > shed.capacity) {
      return res.status(400).json({
        success: false,
        message: `Total birds (${shed.totalBirds.toLocaleString()}) cannot exceed Total Capacity (${shed.capacity.toLocaleString()}).`,
      });
    }

    await shed.save();

    const populated = await Shed.findById(shed._id)
      .populate('farm', 'name code')
      .populate('createdBy', 'name email')
      .lean();

    return res.json({
      success: true,
      message: 'Shed updated successfully.',
      shed: populated,
    });
  } catch (err) {
    console.error('Error updating shed:', err);
    return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
  }
}

// 5. TOGGLE Active / Inactive Status
export async function toggleShedStatus(req, res) {
  try {
    if (!canManageSheds(req.user )) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage sheds.',
      });
    }

    const shed = await Shed.findById(req.params.id);
    if (!shed) {
      return res.status(404).json({ success: false, message: 'Shed not found.' });
    }

    shed.active = !shed.active;
    await shed.save();

    return res.json({
      success: true,
      message: `Shed ${shed.active ? 'activated' : 'deactivated'} successfully.`,
      shed,
    });
  } catch (err) {
    return res.status(500).json({ 
       success: false,
       message:err.message || 'Internal Server Error '
      
     });
  }
}



  