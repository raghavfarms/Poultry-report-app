import { api } from '../../api/client.js';

export async function fetchStockInwards(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.itemType && params.itemType !== 'All') query.append('itemType', params.itemType);
  if (params.status && params.status !== 'All') query.append('status', params.status);
  if (params.fromDate) query.append('fromDate', params.fromDate);
  if (params.toDate) query.append('toDate', params.toDate);
  if (params.search) query.append('search', params.search);

  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/inward${qs}`);
}

export async function createStockInwardApi(payload) {
  return await api('/feed-med-raw/inward', {  
    method: 'POST',
    body: payload,
  });      
}

export async function bulkCreateStockInwardsApi(payload) {
  return await api('/feed-med-raw/inward/bulk', {
    method: 'POST',
    body: payload,
  });
}

export async function cancelStockInwardApi(id) {
  return await api(`/feed-med-raw/inward/${id}/cancel`, {
    method: 'PATCH',
  });
}
    
export async function fetchFarmStocks(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.stockCategory && params.stockCategory !== 'All') {
    query.append('stockCategory', params.stockCategory);
  }

  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/inward/stock${qs}`);
}

export async function updateFarmStockApi(stockId, payload) {
  return await api(`/feed-med-raw/inward/stock/${stockId}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function fetchFeedTraceabilityApi(params = {}) {
  const query = new URLSearchParams();
  if (params.q) query.append('q', params.q);
  if (params.inwardId) query.append('inwardId', params.inwardId);
  if (params.itemId) query.append('itemId', params.itemId);
  if (params.productionBatchId) query.append('productionBatchId', params.productionBatchId);
  if (params.formulationId) query.append('formulationId', params.formulationId);
  if (params.farm) query.append('farm', params.farm);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/inward/trace${qs}`);
}

export async function fetchFeedStockRegisterApi(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.date) query.append('date', params.date);
  if (params.fromDate) query.append('fromDate', params.fromDate);
  if (params.toDate) query.append('toDate', params.toDate);
  if (params.stockCategory && params.stockCategory !== 'All') {
    query.append('stockCategory', params.stockCategory);
  }
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/inward/register${qs}`);
}

export async function fetchPendingFeedStockAuditsApi(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/inward/register/audit/pending${qs}`);
}

export async function saveFeedStockAuditApi(payload) {
  return await api('/feed-med-raw/inward/register/audit', {
    method: 'POST',
    body: payload,
  });
}

export async function approveFeedStockAuditApi(payload) {
  return await api('/feed-med-raw/inward/register/audit/approve', {
    method: 'POST',
    body: payload,
  });
}

export async function rejectFeedStockAuditApi(payload) {
  return await api('/feed-med-raw/inward/register/audit/reject', {
    method: 'POST',
    body: payload,
  });
}

export async function clearFeedStockAuditApi(params = {}) {
  const query = new URLSearchParams();
  if (params.farm) query.append('farm', params.farm);
  if (params.date) query.append('date', params.date);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await api(`/feed-med-raw/inward/register/audit${qs}`, {
    method: 'DELETE',
  });
}

export async function resetFarmTestDataApi(payload) {
  return await api('/feed-med-raw/inward/reset-farm-data', {
    method: 'POST',
    body: payload,
  });
}

 
