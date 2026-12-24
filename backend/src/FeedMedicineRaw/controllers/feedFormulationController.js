import FeedFormulation from '../models/FeedFormulation.js';
import FarmStock from '../models/FarmStock.js';
import { getNextBomNumber } from '../services/FeedFormulationCodeService.js';

const VALID_FARMS = ['Raghav', 'Sanjana', 'All Farms'];
const VALID_FEED_TYPES = [
  'CHICKS',
  'GROWER',
  'DEVELOPER',
  'PRE-BREEDER',
  'PHASE-1',
  'PHASE-2',
  'PHASE-3',
  'PHASE-4',
  'MALE FEED',
  'OTHER',
];
const VALID_CONSUMED_BY = ['ALL BIRDS', 'FEMALE', 'MALE'];

/**
 * Normalizes formulation items and computes total batch weight & percentages.
 */
function processFormulationItems(items = [], batchSize = 1000) {
  let calculatedTotal = 0;
  const processedItems = items.map((item) => {
    const qty = Number(item.quantity) || 0;
    calculatedTotal += qty;
    const pct = batchSize > 0 ? Number(((qty / batchSize) * 100).toFixed(2)) : 0;
    return {
      itemId: item.itemId,
      itemType: item.itemType,
      itemName: item.itemName,
      quantity: qty,
      percentage: pct,
      uom: item.uom || 'kg',
    };
  });

  return {
    processedItems,
    totalWeight: Number(calculatedTotal.toFixed(3)),
  };
}

/**
 * 1. CREATE FEED FORMULATION (BOM)
 * POST /api/feed-med-raw/formulations
 */

export async function createFormulation(req, res) {
  try {
    const {
      feedName,
      farm = 'All Farms',
      feedType,
      consumedBy,
      flockName,
      targetBatchSize = 1000,
      startDate,
      endDate,
      items = [],
      notes,
    } = req.body;

    // Validation
    if (!feedName || !feedName.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Feed Name is required.',
      });
    }

    if (!items || items.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'At least one ingredient is required in the formulation.',
      });
    }

    // Check duplicate feed name
    const existing = await FeedFormulation.findOne({
      feedName: { $regex: new RegExp(`^${feedName.trim()}$`, 'i') },
    });

    if (existing) {
      return res.status(409).json({
        success: false,
        error: `A formulation named "${feedName.trim()}" already exists.`,
      });
    }

    const batchSize = Number(targetBatchSize) || 1000;
    const { processedItems, totalWeight } = processFormulationItems(items, batchSize);

    // Auto-generate BOM Number
    const nextBom = await getNextBomNumber();

    const resolvedFeedType = feedType || 'PHASE-2';
    if (resolvedFeedType === 'MALE FEED' && consumedBy && consumedBy !== 'MALE') {
      return res.status(400).json({
        success: false,
        error: 'MALE FEED can only have Consumed By set to MALE.',
      });
    }
    const resolvedConsumedBy = resolvedFeedType === 'MALE FEED' ? 'MALE' : consumedBy || 'ALL BIRDS';

    const newFormulation = await FeedFormulation.create({
      bomNumber: nextBom,
      feedName: feedName.trim(),
      farm: farm || 'All Farms',
      feedType: resolvedFeedType,
      consumedBy: resolvedConsumedBy,
      flockName: flockName?.trim() || 'All Flocks',
      targetBatchSize: batchSize,
      totalWeight,
      startDate: startDate || null,
      endDate: endDate || null,
      items: processedItems,
      notes: notes?.trim() || '',
      isActive: true,
    });

    return res.status(201).json({
      success: true,
      message: 'Feed Formulation created successfully',
      data: newFormulation,
    });
  } catch (err) {
    console.error('Error creating formulation:', err);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

/**
 * 2. GET ALL FORMULATIONS (with search & filters)
 * GET /api/feed-med-raw/formulations
 */
export async function getFormulations(req, res) {
  try {
    
    const { search, feedType, status, farm } = req.query;

    const query = {};

    if (feedType && feedType !== 'All') {
      query.feedType = feedType;
    }

    if (farm && farm !== 'All' && farm !== 'All Farms') {
      query.$or = [{ farm }, { farm: 'All Farms' }, { farm: null }, { farm: { $exists: false } }];
    }

    if (status === 'active') {
      query.isActive = true;
    } else if (status === 'inactive') {
      query.isActive = false;
    }

    if (search && search.trim()) {
      const regex = new RegExp(search.trim(), 'i');
      const searchConditions = [
        { feedName: regex },
        { bomNumber: regex },
        { flockName: regex },
      ];
      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchConditions }];
        delete query.$or;
      } else {
        query.$or = searchConditions;
      }
    }

    const formulations = await FeedFormulation.find(query)
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      count: formulations.length,
      data: formulations,
    });
  } catch (err) {
    console.error('Error fetching formulations:', err);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

/**
 * 3. GET FORMULATION BY ID
 * GET /api/feed-med-raw/formulations/:id
 */
export async function getFormulationById(req, res) {
  try {
    const { id } = req.params;
    const formulation = await FeedFormulation.findById(id).lean();

    if (!formulation) {
      return res.status(404).json({ success: false, error: 'Formulation not found' });
    }

    return res.status(200).json({ success: true, data: formulation });
  } catch (err) {
    console.error('Error fetching formulation by ID:', err);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

/**
 * 4. UPDATE FORMULATION
 * PUT /api/feed-med-raw/formulations/:id
 */
export async function updateFormulation(req, res) {
  try {
    const { id } = req.params;
    const {
      feedName,
      farm,
      feedType,
      consumedBy,
      flockName,
      targetBatchSize = 1000,
      startDate,  
      endDate,  
      items = [],
      notes,
    } = req.body;

    const formulation = await FeedFormulation.findById(id);
    if (!formulation) {
      return res.status(404).json({ success: false, error: 'Formulation not found' });
    }

    // Check duplicate name
    if (feedName && feedName.trim() !== formulation.feedName) {
      const existing = await FeedFormulation.findOne({
        _id: { $ne: id },
        feedName: { $regex: new RegExp(`^${feedName.trim()}$`, 'i') },
      });
      if (existing) {
        return res.status(409).json({
          success: false,
          error: `A formulation named "${feedName.trim()}" already exists.`,
        });
      }
    }

    const batchSize = Number(targetBatchSize) || formulation.targetBatchSize || 1000;
    const { processedItems, totalWeight } = processFormulationItems(items, batchSize);

    const nextFeedType = feedType || formulation.feedType;
    if (nextFeedType === 'MALE FEED' && consumedBy && consumedBy !== 'MALE') {
      return res.status(400).json({
        success: false,
        error: 'MALE FEED can only have Consumed By set to MALE.',
      });
    }

    formulation.feedName = feedName?.trim() || formulation.feedName;
    if (farm) formulation.farm = farm;
    formulation.feedType = nextFeedType;
    formulation.consumedBy = nextFeedType === 'MALE FEED' ? 'MALE' : consumedBy || formulation.consumedBy;
    formulation.flockName = flockName?.trim() || formulation.flockName;
    formulation.targetBatchSize = batchSize;
    formulation.totalWeight = totalWeight;
    formulation.startDate = startDate || null;
    formulation.endDate = endDate || null;
    formulation.items = processedItems;
    formulation.notes = notes !== undefined ? notes.trim() : formulation.notes;

    await formulation.save();

    return res.status(200).json({
      success: true,
      message: 'Formulation updated successfully',
      data: formulation,
    });
  } catch (err) {
    console.error('Error updating formulation:', err);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  } 
}

/**
 * 5. TOGGLE STATUS (Active / Inactive)
 * PATCH /api/feed-med-raw/formulations/:id/toggle-status
 */
export async function toggleFormulationStatus(req, res) {
  try {
    const { id } = req.params;
    const formulation = await FeedFormulation.findById(id);

    if (!formulation) {
      return res.status(404).json({ success: false, error: 'Formulation not found' });
    }

    formulation.isActive = !formulation.isActive;
    await formulation.save();

    return res.status(200).json({
      success: true,
      message: `Formulation marked as ${formulation.isActive ? 'Active' : 'Inactive'}`,
      data: formulation,
    });
  } catch (err) {
    console.error('Error toggling status:', err);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }  
}

/**
 * 6. BULK IMPORT FORMULATIONS FROM EXCEL
 * POST /api/feed-med-raw/formulations/bulk-import
 */
export async function bulkImportFormulations(req, res) {
  try {
    const { formulations = [] } = req.body;

    if (!Array.isArray(formulations) || formulations.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No formulations provided for import.',
      });
    }

    // Track existing names (case-insensitive) to skip duplicates cleanly
    const existingDocs = await FeedFormulation.find({}, 'feedName').lean();
    const seenNames = new Set(
      existingDocs.map((doc) => String(doc.feedName || '').trim().toLowerCase())
    );

    // Prepare sequential BOM numbers across the batch
    const firstBom = await getNextBomNumber();
    let nextBomSeq = parseInt(firstBom.replace('BOM-', ''), 10) || 1;

    const imported = [];
    const skipped = [];

    for (const raw of formulations) {
      const feedName = String(raw.feedName || '').trim();
      const nameKey = feedName.toLowerCase();

      if (!feedName) {
        skipped.push({ feedName: '(Unnamed)', reason: 'Feed Name is required.' });
        continue;
      }

      if (seenNames.has(nameKey)) {
        skipped.push({ feedName, reason: `Formulation "${feedName}" already exists.` });
        continue;
      }

      const validItems = Array.isArray(raw.items)
        ? raw.items.filter((it) => it && it.itemId && Number(it.quantity) > 0)
        : [];
      if (validItems.length === 0) {
        skipped.push({ feedName, reason: 'At least one matched ingredient (> 0 kg) is required.' });
        continue;
      }

      const farm = VALID_FARMS.includes(raw.farm) ? raw.farm : 'Raghav';
      const feedType = VALID_FEED_TYPES.includes(raw.feedType) ? raw.feedType : 'PHASE-2';

      if (feedType === 'MALE FEED' && raw.consumedBy && raw.consumedBy !== 'MALE') {
        skipped.push({ feedName, reason: 'MALE FEED can only have Consumed By set to MALE.' });
        continue;
      }

      const consumedBy =
        feedType === 'MALE FEED'
          ? 'MALE'
          : VALID_CONSUMED_BY.includes(raw.consumedBy)
            ? raw.consumedBy
            : 'ALL BIRDS';

      const batchSize = Number(raw.targetBatchSize) > 0 ? Number(raw.targetBatchSize) : 1000;
      const { processedItems, totalWeight } = processFormulationItems(validItems, batchSize);
      const bomNumber = `BOM-${String(nextBomSeq).padStart(3, '0')}`;
      nextBomSeq += 1;

      const created = await FeedFormulation.create({
        bomNumber,
        feedName,
        farm,
        feedType,
        consumedBy,
        flockName: String(raw.flockName || '').trim() || 'All Flocks',
        targetBatchSize: batchSize,
        totalWeight,
        startDate: raw.startDate || null,
        endDate: raw.endDate || null,
        items: processedItems,
        notes: String(raw.notes || '').trim(),
        isActive: true,
      });

      seenNames.add(nameKey);
      imported.push(created);
    }

    if (imported.length === 0) {
      return res.status(400).json({
        success: false,
        error:
          skipped[0]?.reason ||
          'No formulations were imported. Please check duplicates or ingredient quantities.',
        skipped,
      });
    }

    return res.status(201).json({
      success: true,
      message: `Imported ${imported.length} formulation(s)${
        skipped.length > 0 ? ` (${skipped.length} skipped)` : ''
      }.`,
      importedCount: imported.length,
      skippedCount: skipped.length,
      data: imported,
      skipped,
    });
  } catch (err) {
    console.error('Error bulk importing formulations:', err);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

/**
 * 7. DELETE FORMULATION
 * DELETE /api/feed-med-raw/formulations/:id
 */
export async function deleteFormulation(req, res) {
  try {
    const { id } = req.params;
    const formulation = await FeedFormulation.findById(id);

    if (!formulation) {
      return res.status(404).json({
        success: false,
        message: 'Formulation not found',
        error: 'Formulation not found',
      });
    }

    // Remove finished feed stock rows referencing this deleted formulation to avoid orphaned stock entries
    await Promise.all([
      FarmStock.deleteMany({ stockCategory: 'FINISHED_FEED', formulation: id }),
      FeedFormulation.deleteOne({ _id: id }),
    ]);

    return res.status(200).json({
      success: true,
      message: `Formulation "${formulation.feedName}" deleted permanently.`,
    });
  } catch (err) {
    console.error('Error deleting formulation:', err);
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: 'Internal server error',
    });
  }
}         






