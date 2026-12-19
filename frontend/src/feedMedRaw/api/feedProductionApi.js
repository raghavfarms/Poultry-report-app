import { api } from '../../api/client.js';

export async function fetchProductionBatches(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.status && params.status !== 'All') query.append('status', params.status);
  if (params.fromDate) query.append('fromDate', params.fromDate);
  if (params.toDate) query.append('toDate', params.toDate);
  if (params.search) query.append('search', params.search);

  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/production${qs}`);
}

export async function createProductionBatchApi(payload) {
  return await api('/feed-med-raw/production', {
    method: 'POST',
    body: payload,
  });
}

export async function cancelProductionBatchApi(id) {
  return await api(`/feed-med-raw/production/${id}/cancel`, {
    method: 'PATCH',
  });
}
