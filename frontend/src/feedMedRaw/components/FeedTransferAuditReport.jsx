import { useState, useEffect, useMemo } from 'react';
import * as XLSX from 'xlsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { fetchFeedTransfersApi } from '../api/feedTransferApi.js';
import FeedTransferModal from './FeedTransferModal.jsx';

function formatQty(n) {
  const num = Number(n) || 0;
  return Number.isInteger(num)
    ? num.toLocaleString('en-IN')
    : num.toLocaleString('en-IN', { maximumFractionDigits: 3 });
}

export default function FeedTransferAuditReport({
  firms = [],
  selectedFarm = '',
}) {
  const { user } = useAuth();
  const canTransfer =
    ['admin', 'developer'].includes(user?.role) ||
    user?.permissions?.feed_raw_transfer === true;

  const [transfers, setTransfers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [farmFilter, setFarmFilter] = useState(selectedFarm || '');
  const [directionFilter, setDirectionFilter] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);

  useEffect(() => {
    if (selectedFarm) {
      setFarmFilter(selectedFarm);
    }
  }, [selectedFarm]);

  useEffect(() => {
    let isMounted = true;
    async function load() {
      setLoading(true);
      try {
        const res = await fetchFeedTransfersApi({
          status: statusFilter,
          stockCategory: categoryFilter,
          farm: farmFilter,
          direction: directionFilter,
          search: searchTerm,
          limit: 200,
        });
        if (isMounted) {
          setTransfers(res.transfers || []);
        }
      } catch (err) {
        console.error('Failed to load feed transfer audit history:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    load();
    return () => {
      isMounted = false;
    };
  }, [statusFilter, categoryFilter, farmFilter, directionFilter, searchTerm, refreshKey]);

  const activeModalFirm = useMemo(() => {
    if (farmFilter) return firms.find((f) => String(f._id) === String(farmFilter)) || firms[0] || null;
    return firms[0] || null;
  }, [firms, farmFilter]);

  const handleExportExcel = () => {
    if (!transfers.length) return;
    const rows = transfers.map((t) => ({
      'Transfer Ref': t.transferNumber,
      Date: new Date(t.transferDate || t.createdAt).toLocaleDateString('en-IN'),
      Category: t.stockCategory === 'RAW_MATERIAL' ? 'Raw Material' : 'Feed Medicine',
      Item: t.item?.name || '—',
      Code: t.item?.code || '',
      Batch: t.batchNumber || '—',
      Expiry: t.expiryDate || '—',
      'From Farm': t.fromFarm?.name || '—',
      'To Farm': t.toFarm?.name || '—',
      Quantity: t.quantity,
      Unit: t.baseUom,
      Status: t.status,
      'Carried By': t.transportDetails?.carriedBy || '',
      'Requested By': t.requestedByName || t.requestedBy?.name || '—',
      'Actioned By': t.actionedByName || '—',
      'Decline Reason': t.rejectionReason || '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Transfer History');
    XLSX.writeFile(wb, `FeedMedRaw_Transfer_History_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const statusColors = {
    PENDING: 'bg-amber-100 text-amber-900 border-amber-200',
    ACCEPTED: 'bg-emerald-100 text-emerald-900 border-emerald-200',
    REJECTED: 'bg-rose-100 text-rose-900 border-rose-200',
    CANCELLED: 'bg-slate-100 text-slate-700 border-slate-200',
  };

  const renderStatusLabel = (status) => {
    if (status === 'PENDING') return '⏳ PENDING';
    if (status === 'ACCEPTED') return '✅ ACCEPTED';
    if (status === 'REJECTED') return '❌ DECLINED';
    return '🚫 CANCELLED';
  };

  return (
    <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      {/* Top Controls Bar */}
      <div className="p-3 sm:p-4 border-b border-slate-100 space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-black text-slate-900 tracking-tight flex items-center gap-1.5">
              <span>📋</span> Inter-Firm Transfer History &amp; Audit Ledger
            </h2>
            <p className="text-[11px] text-slate-500">
              Complete audit history of Raw Material &amp; Feed Medicine stock transfers across farms
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRefreshKey((k) => k + 1)}
              className="p-1.5 text-slate-500 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs font-bold transition cursor-pointer"
              title="Refresh"
            >
              🔄
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={transfers.length === 0}
              className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-40 text-emerald-800 border border-emerald-200 rounded-lg text-xs font-bold transition cursor-pointer"
            >
              📊 Excel
            </button>
            {canTransfer && activeModalFirm && (
              <button
                type="button"
                onClick={() => setIsTransferModalOpen(true)}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs transition flex items-center gap-1 cursor-pointer shrink-0"
              >
                <span>➕</span>
                <span>New Transfer</span>
              </button>
            )}
          </div>
        </div>

        {/* Status Pills & Filters */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1 overflow-x-auto pb-1 lg:pb-0">
            {[
              { label: 'All Transfers', val: '' },
              { label: '⏳ Pending', val: 'PENDING' },
              { label: '✅ Accepted', val: 'ACCEPTED' },
              { label: '❌ Declined', val: 'REJECTED' },
              { label: '🚫 Cancelled', val: 'CANCELLED' },
            ].map((p) => (
              <button
                key={p.val}
                type="button"
                onClick={() => setStatusFilter(p.val)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition shrink-0 cursor-pointer border ${
                  statusFilter === p.val
                    ? 'bg-slate-800 text-white border-slate-800 shadow-2xs'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-8 px-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
            >
              <option value="">All Categories</option>
              <option value="RAW_MATERIAL">🌾 Raw Material</option>
              <option value="FEED_MEDICINE">💊 Feed Medicine</option>
            </select>

            {firms.length > 0 && (
              <select
                value={farmFilter}
                onChange={(e) => {
                  setFarmFilter(e.target.value);
                  if (!e.target.value) setDirectionFilter('');
                }}
                className="h-8 px-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
              >
                <option value="">All Farms</option>
                {firms.map((f) => (
                  <option key={f._id} value={f._id}>
                    🏢 {f.name}
                  </option>
                ))}
              </select>
            )}

            {farmFilter && (
              <select
                value={directionFilter}
                onChange={(e) => setDirectionFilter(e.target.value)}
                className="h-8 px-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
              >
                <option value="">All (In &amp; Out)</option>
                <option value="incoming">📥 Incoming Only</option>
                <option value="outgoing">📤 Outgoing Only</option>
              </select>
            )}

            <div className="relative flex-1 min-w-[170px] sm:w-52">
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search ref, item, batch..."
                className="w-full h-8 pl-7 pr-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
              <span className="absolute left-2 top-2 text-slate-400 text-xs">🔍</span>
            </div>
          </div>
        </div>
      </div>

      {/* Body */}
      {loading ? (
        <div className="py-12 text-center text-slate-400 text-xs font-medium space-y-1">
          <span className="animate-spin text-xl block">⏳</span>
          <span>Loading transfer audit history...</span>
        </div>
      ) : transfers.length === 0 ? (
        <div className="py-12 text-center text-slate-400 space-y-1">
          <span className="text-3xl block">📑</span>
          <p className="font-bold text-xs text-slate-600">No transfer records found</p>
          <p className="text-[11px]">
            Completed, declined, cancelled, and pending farm transfers will appear here.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table View */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[10px] font-black uppercase text-slate-500 tracking-wider">
                  <th className="py-2.5 px-3">Date &amp; Ref</th>
                  <th className="py-2.5 px-3">Direction</th>
                  <th className="py-2.5 px-3">Item &amp; Batch</th>
                  <th className="py-2.5 px-3 text-right">Transfer Qty</th>
                  <th className="py-2.5 px-3 text-center">Status</th>
                  <th className="py-2.5 px-3">Requested By</th>
                  <th className="py-2.5 px-3">Actioned By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transfers.map((t) => {
                  const isRaw = t.stockCategory === 'RAW_MATERIAL';
                  return (
                    <tr key={t._id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-bold text-slate-900 text-xs">
                          {t.transferNumber}
                        </div>
                        <div className="text-[10px] text-slate-600 font-semibold mt-0.5">
                          {new Date(t.transferDate || t.createdAt).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </div>
                        <div className="text-[9px] text-slate-400">
                          {new Date(t.createdAt).toLocaleTimeString('en-IN', {
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: true,
                          })}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1 font-bold text-[11px]">
                          <span className="text-blue-700">{t.fromFarm?.name}</span>
                          <span className="text-slate-400 text-xs">➔</span>
                          <span className="text-emerald-700">{t.toFarm?.name}</span>
                        </div>
                        <div className="flex items-center gap-1 mt-0.5">
                          {farmFilter && (
                            String(t.toFarm?._id || t.toFarm) === String(farmFilter) ? (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200">
                                📥 INWARD
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-blue-100 text-blue-800 border border-blue-200">
                                📤 OUTWARD
                              </span>
                            )
                          )}
                          {t.transportDetails?.carriedBy && (
                            <span className="text-[9px] text-slate-500">
                              👤 {t.transportDetails.carriedBy}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 text-xs flex items-center gap-1">
                          <span>{isRaw ? '🌾' : '💊'}</span>
                          <span>{t.item?.name || 'Item'}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] text-slate-500 mt-0.5">
                          <span
                            className={`px-1 rounded text-[9px] font-bold ${
                              isRaw ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800'
                            }`}
                          >
                            {isRaw ? 'Raw' : 'Med'}
                          </span>
                          {!isRaw && t.batchNumber && (
                            <span className="font-mono bg-slate-100 px-1 rounded border border-slate-200">
                              #{t.batchNumber}
                            </span>
                          )}
                          {!isRaw && t.expiryDate && <span>Exp: {t.expiryDate}</span>}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-right">
                        <span className="font-black text-sm text-slate-900">
                          {formatQty(t.quantity)}
                        </span>{' '}
                        <span className="text-[10px] font-semibold text-slate-500">{t.baseUom}</span>
                      </td>

                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            statusColors[t.status] || 'bg-slate-100'
                          }`}
                        >
                          {renderStatusLabel(t.status)}
                        </span>
                        {t.rejectionReason && (
                          <div
                            className="text-[9px] text-rose-600 italic mt-0.5 max-w-[140px] truncate mx-auto"
                            title={t.rejectionReason}
                          >
                            "{t.rejectionReason}"
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-slate-600 text-[11px]">
                        <div className="font-medium text-slate-800">
                          {t.requestedByName || t.requestedBy?.name || 'User'}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-slate-600 text-[11px]">
                        {t.actionedByName ? (
                          <div>
                            <div className="font-medium text-slate-800">{t.actionedByName}</div>
                            {t.actionedAt && (
                              <div className="text-[9px] text-slate-400">
                                {new Date(t.actionedAt).toLocaleDateString('en-IN', {
                                  day: '2-digit',
                                  month: 'short',
                                  year: 'numeric',
                                })}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 italic text-[10px]">Waiting Admin/Dev</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden divide-y divide-slate-100 p-2.5 space-y-2">
            {transfers.map((t) => {
              const isRaw = t.stockCategory === 'RAW_MATERIAL';
              return (
                <div
                  key={t._id}
                  className="p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-[11px] text-slate-600">
                        {t.transferNumber}
                      </span>
                      <div className="font-bold text-slate-900 text-xs mt-0.5">
                        {isRaw ? '🌾' : '💊'} {t.item?.name || 'Item'}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[9px] font-bold border shrink-0 ${
                        statusColors[t.status] || 'bg-slate-100'
                      }`}
                    >
                      {renderStatusLabel(t.status)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-bold text-slate-700">
                      {t.fromFarm?.name} ➔ {t.toFarm?.name}
                    </span>
                    <span className="font-black text-indigo-700">
                      {formatQty(t.quantity)} {t.baseUom}
                    </span>
                  </div>

                  <div className="text-[10px] text-slate-500 flex flex-wrap justify-between gap-1 pt-1 border-t border-slate-200/70">
                    <span>Req: {t.requestedByName || 'User'}</span>
                    <span>
                      {t.actionedByName ? `Act: ${t.actionedByName}` : 'Pending approval'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {canTransfer && activeModalFirm && (
        <FeedTransferModal
          isOpen={isTransferModalOpen}
          onClose={() => setIsTransferModalOpen(false)}
          fromFirm={activeModalFirm}
          firms={firms}
          onSuccess={() => setRefreshKey((k) => k + 1)}
        />
      )}
    </div>
  );
}
