import { api } from '../../api/client.js';

export async function fetchAvailableTransferStockApi({ farm, category = 'ALL' }) {
  const query = new URLSearchParams();
  if (farm) query.append('farm', farm);
  if (category) query.append('category', category);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/transfers/available-stock${qs}`);
}

export async function createFeedTransferApi(payload) {
  return await api('/feed-med-raw/transfers', {
    method: 'POST',
    body: payload,
  });
}

export async function fetchFeedTransfersApi(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.status) query.append('status', params.status);
  if (params.stockCategory) query.append('stockCategory', params.stockCategory);
  if (params.direction) query.append('direction', params.direction);
  if (params.search) query.append('search', params.search);
  if (params.limit) query.append('limit', String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/transfers${qs}`);
}

export async function fetchPendingFeedTransfersApi(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/transfers/pending${qs}`);
}

export async function acceptFeedTransferApi(id) {
  return await api(`/feed-med-raw/transfers/${id}/accept`, {
    method: 'PATCH',
  });
}

export async function rejectFeedTransferApi(id, reason = '') {
  return await api(`/feed-med-raw/transfers/${id}/reject`, {
    method: 'PATCH',
    body: { reason },
  });
}

export async function cancelFeedTransferApi(id) {
  return await api(`/feed-med-raw/transfers/${id}/cancel`, {
    method: 'PATCH',
  });
}
