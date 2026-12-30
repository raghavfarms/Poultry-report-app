import { api } from '../../api/client.js';

export async function fetchDailyFlockShedEntries(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.flockId) query.append('flockId', params.flockId);
  if (params.entryDate) query.append('entryDate', params.entryDate);
  if (params.status && params.status !== 'All') query.append('status', params.status);

  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/flock-entries${qs}`);
}

export async function createDailyFlockShedEntryApi(payload) {
  return await api('/feed-med-raw/flock-entries', {
    method: 'POST',
    body: payload,
  });
}

export async function bulkCreateDailyFlockShedEntriesApi(payload) {
  return await api('/feed-med-raw/flock-entries/bulk', {
    method: 'POST',
    body: payload,
  });
}

export async function updateDailyFlockShedEntryApi(id, payload) {
  return await api(`/feed-med-raw/flock-entries/${id}`, {
    method: 'PUT',
    body: payload,
  });
}

export async function cancelDailyFlockShedEntryApi(id) {
  return await api(`/feed-med-raw/flock-entries/${id}/cancel`, {
    method: 'PATCH',
  });
}
