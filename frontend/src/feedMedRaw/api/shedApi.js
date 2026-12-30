import { api } from '../../api/client.js';

/**
 * Fetch poultry farms permitted for the logged-in user in FeedMedRaw module
 */
export async function fetchShedFirms() {
  const res = await api('/firms?module=feed-med-raw');
  return res?.firms || [];
}

/**
 * Fetch all active poultry farms (used as Transfer destination farms)
 */
export async function fetchAllTransferFirms() {
  const res = await api('/feed-med-raw/transfers/destination-farms');
  return res?.firms || [];
}

/**
 * 1. Fetch all sheds with optional filters
 * @param {Object} params - { farm, shedType, search, includeInactive }
 */
export async function fetchSheds(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.shedType && params.shedType !== 'All') query.append('shedType', params.shedType);
  if (params.search) query.append('search', params.search);
  if (params.includeInactive) query.append('includeInactive', 'true');

  const queryString = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/sheds${queryString}`);
}

/**
 * 2. Fetch a single shed by ID
 */
export async function fetchShedById(id) {
  return await api(`/feed-med-raw/sheds/${id}`);
}

/**
 * 3. Create a new shed
 * @param {Object} shedData - { code, name, farm, shedType, capacity }
 */
export async function createShedApi(shedData) {
  return await api('/feed-med-raw/sheds', {
    method: 'POST',
    body: shedData,
  });
}

/**
 * 4. Update an existing shed
 */
export async function updateShedApi(id, updateData) {
  return await api(`/feed-med-raw/sheds/${id}`, {
    method: 'PUT',
    body: updateData,
  });
}

/**
 * 5. Toggle Active/Inactive status
 */
export async function toggleShedStatusApi(id) {
  return await api(`/feed-med-raw/sheds/${id}/status`, {
    method: 'PATCH',
  });
}
