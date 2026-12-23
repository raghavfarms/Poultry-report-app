import { api } from '../../api/client.js';

/**
 * 1. Fetch all flocks with optional filters
 * @param {Object} params - { farm, status, stage, search }
 */
export async function fetchFlocks(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.status) query.append('status', params.status);
  if (params.stage && params.stage !== 'All') query.append('stage', params.stage);
  if (params.search) query.append('search', params.search);

  const queryString = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/flocks${queryString}`);
}

/**
 * 2. Fetch a single flock by ID
 */
export async function fetchFlockById(id) {
  return await api(`/feed-med-raw/flocks/${id}`);
}

/**
 * 3. Create a new flock & multi-shed placements
 */
export async function createFlockApi(flockData) {
  return await api('/feed-med-raw/flocks', {
    method: 'POST',
    body: flockData,
  });
}

/**
 * 4. Update an existing flock & placements
 */
export async function updateFlockApi(id, updateData) {
  return await api(`/feed-med-raw/flocks/${id}`, {
    method: 'PUT',
    body: updateData,
  });
}

/**
 * 5. Update flock status (Active / Completed / Inactive)
 */
export async function updateFlockStatusApi(id, status) {
  return await api(`/feed-med-raw/flocks/${id}/status`, {
    method: 'PATCH',
    body: status ? { status } : {},
  });
}

/**
 * 5b. Place / Shift Same Flock into Sheds (Gate Arrival -> Brooding Sheds)
 */
export async function assignFlockToShedsApi(id, payload) {
  return await api(`/feed-med-raw/flocks/${id}/assign-sheds`, {
    method: 'POST',
    body: payload,
  });
}

/**
 * 6. Shift BR Flock -> BP Flock (Multi-Day, Multi-Shed & Inter-Farm Split)
 */
export async function shiftBrToBpApi(id, payload) {
  return await api(`/feed-med-raw/flocks/${id}/shift-bp`, {
    method: 'POST',
    body: payload,
  });
}

/**
 * 7. Delete a flock
 */
export async function deleteFlockApi(id) {
  return await api(`/feed-med-raw/flocks/${id}`, {
    method: 'DELETE',
  });
}
