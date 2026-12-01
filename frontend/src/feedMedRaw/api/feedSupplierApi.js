import { api } from '../../api/client.js';

/**
 * 1. Fetch all Feed Med & Raw suppliers with optional search and inactive filter
 * @param {Object} params - { search: '', includeInactive: false }
 */
export async function fetchFeedSuppliers(params = {}) {
  const query = new URLSearchParams();
  if (params.search) query.append('search', params.search);
  if (params.includeInactive) query.append('includeInactive', 'true');

  const queryString = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/suppliers${queryString}`);
}

/**
 * 2. Fetch a single supplier by ID
 */
export async function fetchFeedSupplierById(id) {
  return await api(`/feed-med-raw/suppliers/${id}`);
}

/**
 * 3. Create a new supplier
 * @param {Object} supplierData - { code, name, contactPerson, mobile, email, address, gstin }
 */
export async function createFeedSupplierApi(supplierData) {
  return await api('/feed-med-raw/suppliers', {
    method: 'POST',
    body: supplierData,
  });
}

/**
 * 4. Update an existing supplier
 */
export async function updateFeedSupplierApi(id, updateData) {
  return await api(`/feed-med-raw/suppliers/${id}`, {
    method: 'PUT',
    body: updateData,
  });
}

/**
 * 5. Toggle Active/Inactive status (Soft delete)
 */
export async function toggleFeedSupplierStatusApi(id) {
  return await api(`/feed-med-raw/suppliers/${id}/status`, {
    method: 'PATCH',
  });
}

/**
 * 6. Bulk import suppliers from Excel
 */
export async function bulkImportFeedSuppliersApi(suppliers) {
  return await api('/feed-med-raw/suppliers/bulk-import', {
    method: 'POST',
    body: { suppliers },
  });
}
