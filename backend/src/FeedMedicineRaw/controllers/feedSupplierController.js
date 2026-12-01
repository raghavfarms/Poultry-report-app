import FeedSupplier from '../models/FeedSupplier.js';

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canManageSuppliers(user) {
  return !user || ['admin', 'developer'].includes(user.role);
}

// 1. CREATE Feed Supplier
export async function createFeedSupplier(req, res) {
  try {
    if (!canManageSuppliers(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage suppliers.',
      });
    }

    const { code, name, contactPerson, mobile, email, address, gstin } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Supplier name is required.',
      });
    }

    let finalCode = code ? code.trim().toUpperCase() : '';
    if (!finalCode) {
      const count = await FeedSupplier.countDocuments();
      let counter = count + 1;
      finalCode = `SUP-${String(counter).padStart(3, '0')}`;
      let exists = await FeedSupplier.findOne({ code: finalCode });
      while (exists) {
        counter++;
        finalCode = `SUP-${String(counter).padStart(3, '0')}`;
        exists = await FeedSupplier.findOne({ code: finalCode });
      }
    } else {
      const existing = await FeedSupplier.findOne({ code: finalCode });
      if (existing) {
        return res.status(409).json({
          success: false,
          message: `Supplier with code '${finalCode}' already exists.`,
        });
      }
    }

    const supplier = await FeedSupplier.create({
      code: finalCode,
      name: name.trim(),
      contactPerson: contactPerson?.trim() || '',
      mobile: mobile?.trim() || '',
      email: email?.trim().toLowerCase() || '',
      address: address?.trim() || '',
      gstin: gstin?.trim().toUpperCase() || '',
      createdBy: req.user._id,
    });

    return res.status(201).json({
      success: true,
      message: 'Supplier created successfully.',
      supplier,
    });
  } catch (err) {
    console.error('Error creating feed supplier:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error',
    });
  }
}

// 2. GET all Feed Suppliers (with Search & Inactive toggle)
export async function getFeedSuppliers(req, res) {
  try {
    const { search, includeInactive } = req.query;

    const filter = {};
    if (includeInactive !== 'true') {
      filter.active = true;
    }

    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      filter.$or = [
        { name: { $regex: q, $options: 'i' } },
        { code: { $regex: q, $options: 'i' } },
        { contactPerson: { $regex: q, $options: 'i' } },
        { mobile: { $regex: q, $options: 'i' } },
        { gstin: { $regex: q, $options: 'i' } },
      ];
    }

    const suppliers = await FeedSupplier.find(filter)
      .populate('createdBy', 'name email')
      .sort({ name: 1 })
      .lean();

    return res.json({
      success: true,
      count: suppliers.length,
      suppliers,
    });
  } catch (err) {
    console.error('Error fetching feed suppliers:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error',
    });
  }
}

// 3. GET Feed Supplier by ID
export async function getFeedSupplierById(req, res) {
  try {
    const supplier = await FeedSupplier.findById(req.params.id)
      .populate('createdBy', 'name email')
      .lean();

    if (!supplier) {
      return res.status(404).json({
        success: false,
        message: 'Supplier not found.',
      });
    }

    return res.json({ success: true, supplier });
  } catch (err) {
    console.error('Error fetching feed supplier:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error',
    });
  }
}

// 4. UPDATE Feed Supplier
export async function updateFeedSupplier(req, res) {
  try {
    if (!canManageSuppliers(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage suppliers.',
      });
    }

    const { name, contactPerson, mobile, email, address, gstin } = req.body;

    const supplier = await FeedSupplier.findById(req.params.id);
    if (!supplier) {
      return res.status(404).json({
        success: false,
        message: 'Supplier not found.',
      });
    }

    if (name && name.trim()) supplier.name = name.trim();
    if (contactPerson !== undefined) supplier.contactPerson = contactPerson.trim();
    if (mobile !== undefined) supplier.mobile = mobile.trim();
    if (email !== undefined) supplier.email = email.trim().toLowerCase();
    if (address !== undefined) supplier.address = address.trim();
    if (gstin !== undefined) supplier.gstin = gstin.trim().toUpperCase();

    await supplier.save();

    return res.json({
      success: true,
      message: 'Supplier updated successfully.',
      supplier,
    });
  } catch (err) {
    console.error('Error updating feed supplier:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error',
    });
  }
}

// 5. ACTIVATE / DEACTIVATE (Soft Delete)
export async function toggleFeedSupplierStatus(req, res) {
  try {
    if (!canManageSuppliers(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage suppliers.',
      });
    }

    const supplier = await FeedSupplier.findById(req.params.id);
    if (!supplier) {
      return res.status(404).json({
        success: false,
        message: 'Supplier not found.',
      });
    }

    supplier.active = !supplier.active;
    await supplier.save();

    return res.json({
      success: true,
      message: `Supplier ${supplier.active ? 'activated' : 'deactivated'} successfully.`,
      supplier,
    });
  } catch (err) {
    console.error('Error toggling feed supplier status:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error',
    });
  }
}

// 6. BULK IMPORT Feed Suppliers from Excel
export async function bulkImportFeedSuppliers(req, res) {
  try {
    if (!canManageSuppliers(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Admin and Developer accounts can manage suppliers.',
      });
    }

    const { suppliers } = req.body;
    if (!Array.isArray(suppliers) || suppliers.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No suppliers data provided.',
      });
    }

    const validSuppliers = suppliers.filter((s) => s && s.name && String(s.name).trim().length > 0);
    if (validSuppliers.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid supplier names found.',
      });
    }

    let currentCount = await FeedSupplier.countDocuments();
    const existingCodes = new Set(
      (await FeedSupplier.find({}, { code: 1 }).lean()).map((d) => d.code)
    );

    const getNextCode = () => {
      currentCount++;
      let code = `SUP-${String(currentCount).padStart(3, '0')}`;
      while (existingCodes.has(code)) {
        currentCount++;
        code = `SUP-${String(currentCount).padStart(3, '0')}`;
      }
      existingCodes.add(code);
      return code;
    };

    const bulkOps = validSuppliers.map((s) => {
      const name = String(s.name).trim();
      const code = s.code?.trim().toUpperCase() || getNextCode();
      const gstin = s.gstin?.trim().toUpperCase() || '';

      return {
        updateOne: {
          filter: {
            $or: [
              { name: new RegExp(`^${escapeRegex(name)}$`, 'i') },
              ...(gstin ? [{ gstin }] : []),
            ],
          },
          update: {
            $setOnInsert: { code, createdBy: req.user._id },
            $set: {
              name,
              contactPerson: s.contactPerson?.trim() || '',
              mobile: s.mobile?.trim() || '',
              email: s.email?.trim().toLowerCase() || '',
              address: s.address?.trim() || '',
              gstin,
              active: true,
            },
          },
          upsert: true,
        },
      };
    });

    const result = await FeedSupplier.bulkWrite(bulkOps);
    return res.json({
      success: true,
      message: `Imported successfully! (${result.upsertedCount} added, ${result.modifiedCount} updated)`,
      result,
    });
  } catch (err) {
    console.error('Error bulk importing feed suppliers:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error',
    });
  }
}
