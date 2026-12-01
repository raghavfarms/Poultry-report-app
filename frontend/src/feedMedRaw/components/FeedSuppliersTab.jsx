import { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  createFeedSupplierApi,
  updateFeedSupplierApi,
  toggleFeedSupplierStatusApi,
  bulkImportFeedSuppliersApi,
} from '../api/feedSupplierApi.js';

const INITIAL_SUPPLIER_FORM = {
  name: '',
  contactPerson: '',
  mobile: '',
  email: '',
  address: '',
  gstin: '',
};

export default function FeedSuppliersTab({
  canManage,
  allSuppliers = [],
  loadingSuppliers = false,
  loadSuppliers,
}) {
  // Search & Filter states
  const [supplierSearch, setSupplierSearch] = useState('');
  const [supplierStatusFilter, setSupplierStatusFilter] = useState('all');

  // Notifications
  const [supplierSuccessMsg, setSupplierSuccessMsg] = useState('');
  const [supplierError, setSupplierError] = useState('');

  // 3-dot Action Menu
  const [openSupplierMenuId, setOpenSupplierMenuId] = useState(null);

  // Add / Edit Modal states
  const [isSupplierModalOpen, setIsSupplierModalOpen] = useState(false);
  const [editingSupplierId, setEditingSupplierId] = useState(null);
  const [supplierFormData, setSupplierFormData] = useState(INITIAL_SUPPLIER_FORM);
  const [submittingSupplier, setSubmittingSupplier] = useState(false);

  // Bulk Excel Import states
  const [isBulkImportOpen, setIsBulkImportOpen] = useState(false);
  const [importPreview, setImportPreview] = useState([]);
  const [isImporting, setIsImporting] = useState(false);
  const fileInputRef = useRef(null);

  // Close 3-dot menu on outside click
  useEffect(() => {
    if (!openSupplierMenuId) return;
    const handleOutsideClick = () => setOpenSupplierMenuId(null);
    document.addEventListener('click', handleOutsideClick);
    return () => document.removeEventListener('click', handleOutsideClick);
  }, [openSupplierMenuId]);

  // Filtered Suppliers
  const filteredSuppliers = useMemo(() => {
    let list = allSuppliers;
    if (supplierStatusFilter === 'active') {
      list = list.filter((s) => s.active !== false);
    } else if (supplierStatusFilter === 'inactive') {
      list = list.filter((s) => s.active === false);
    }

    if (supplierSearch.trim()) {
      const q = supplierSearch.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.name?.toLowerCase().includes(q) ||
          s.code?.toLowerCase().includes(q) ||
          s.contactPerson?.toLowerCase().includes(q) ||
          s.mobile?.toLowerCase().includes(q) ||
          s.gstin?.toLowerCase().includes(q) ||
          s.address?.toLowerCase().includes(q)
      );
    }
    return list;
  }, [allSuppliers, supplierStatusFilter, supplierSearch]);

  // Modal Handlers
  const handleOpenAddSupplierModal = () => {
    setEditingSupplierId(null);
    setSupplierFormData(INITIAL_SUPPLIER_FORM);
    setSupplierError('');
    setIsSupplierModalOpen(true);
  };

  const handleOpenEditSupplierModal = (sup) => {
    setEditingSupplierId(sup._id);
    setSupplierFormData({
      name: sup.name || '',
      contactPerson: sup.contactPerson || '',
      mobile: sup.mobile || '',
      email: sup.email || '',
      address: sup.address || '',
      gstin: sup.gstin || '',
    });
    setSupplierError('');
    setIsSupplierModalOpen(true);
  };

  const handleCloseSupplierModal = () => {
    setIsSupplierModalOpen(false);
    setEditingSupplierId(null);
    setSupplierFormData(INITIAL_SUPPLIER_FORM);
    setSupplierError('');
  };

  // Create or Update Supplier
  const handleSubmitSupplier = async (e) => {
    e.preventDefault();
    try {
      setSubmittingSupplier(true);
      setSupplierError('');

      if (editingSupplierId) {
        await updateFeedSupplierApi(editingSupplierId, supplierFormData);
        setSupplierSuccessMsg('Supplier updated successfully!');
      } else {
        await createFeedSupplierApi(supplierFormData);
        setSupplierSuccessMsg('Supplier registered successfully!');
      }

      handleCloseSupplierModal();
      await loadSuppliers();
      setTimeout(() => setSupplierSuccessMsg(''), 3500);
    } catch (err) {
      setSupplierError(err?.message || 'Failed to save supplier');
    } finally {
      setSubmittingSupplier(false);
    }
  };

  // Toggle Active / Inactive Status
  const handleToggleSupplierStatus = async (sup) => {
    try {
      setSupplierError('');
      await toggleFeedSupplierStatusApi(sup._id);
      await loadSuppliers();
      setSupplierSuccessMsg(
        `Supplier ${sup.name} ${sup.active !== false ? 'deactivated' : 'activated'} successfully.`
      );
      setTimeout(() => setSupplierSuccessMsg(''), 3500);
    } catch (err) {
      setSupplierError(err?.message || 'Failed to update supplier status');
    }
  };

  // 📥 Download Sample Excel Template
  const handleDownloadSampleExcel = () => {
    const sampleData = [
      {
        'Supplier Name': 'Kamdhenu Agro Industries',
        'Contact Person': 'Rajesh Sharma',
        'Mobile': '9876543210',
        'Email': 'sales@kamdhenuagro.com',
        'GSTIN': '07AAAAA0000A1Z5',
        'Address': 'Karnal, Haryana',
      },
      {
        'Supplier Name': 'Ruchi Soya Feeds Ltd',
        'Contact Person': 'Anil Verma',
        'Mobile': '9123456780',
        'Email': 'dispatch@ruchisoya.com',
        'GSTIN': '',
        'Address': 'Indore, Madhya Pradesh',
      },
    ];

    const ws = XLSX.utils.json_to_sheet(sampleData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Suppliers_Template');
    XLSX.writeFile(wb, 'Feed_Suppliers_Sample_Template.xlsx');
  };

  // 📂 Upload & Read Excel
  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const rawData = XLSX.utils.sheet_to_json(ws);

        const parsed = rawData
          .map((row) => ({
            name: String(
              row['Supplier Name'] || row['name'] || row['Name'] || row['Party Name'] || ''
            ).trim(),
            contactPerson: String(
              row['Contact Person'] || row['contactPerson'] || row['Contact'] || ''
            ).trim(),
            mobile: String(row['Mobile'] || row['mobile'] || row['Phone'] || '').trim(),
            email: String(row['Email'] || row['email'] || '').trim(),
            gstin: String(row['GSTIN'] || row['gstin'] || row['GST'] || '').trim(),
            address: String(row['Address'] || row['address'] || '').trim(),
          }))
          .filter((s) => s.name.length > 0);

        if (parsed.length === 0) {
          alert('No valid supplier rows found! Please ensure column "Supplier Name" is present.');
          return;
        }

        setImportPreview(parsed);
        setIsBulkImportOpen(true);
      } catch (err) {
        console.error('Error reading Excel:', err);
        alert('Failed to parse Excel file. Please upload a valid .xlsx or .xls file.');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsBinaryString(file);
  };

  // 💾 Confirm & Save Bulk Import to Database
  const handleConfirmImport = async () => {
    if (importPreview.length === 0) return;
    try {
      setIsImporting(true);
      const res = await bulkImportFeedSuppliersApi(importPreview);
      setSupplierSuccessMsg(res.message || 'Suppliers imported successfully!');
      setIsBulkImportOpen(false);
      setImportPreview([]);
      await loadSuppliers();
      setTimeout(() => setSupplierSuccessMsg(''), 4000);
    } catch (err) {
      alert(err?.message || 'Failed to import suppliers');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Suppliers Header */}
      <div className="flex justify-between items-center gap-2 bg-white p-3 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span className="text-lg sm:text-2xl shrink-0">🏭</span>
            <h1 className="text-sm sm:text-2xl font-bold text-slate-800 truncate">
              Suppliers Directory
            </h1>
          </div>
          <p className="text-xs text-slate-500 hidden sm:block mt-0.5">
            Manage feed medicine &amp; raw material vendors, contact details, and GSTIN information.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Hidden file input */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            accept=".xlsx, .xls"
            className="hidden"
          />

          {/* 1. Download Sample Button */}
          <button
            type="button"
            onClick={handleDownloadSampleExcel}
            className="bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-700 font-semibold px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg shadow-2xs transition flex items-center gap-1.5 cursor-pointer text-xs shrink-0"
            title="Download sample Supplier Excel template"
          >
            <span>📥</span>
            <span className="hidden sm:inline">Sample Excel</span>
          </button>

          {/* 2. Upload Excel Button */}
          {canManage && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="bg-blue-600 hover:bg-blue-700 text-white font-semibold px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg shadow-xs transition flex items-center gap-1.5 cursor-pointer text-xs shrink-0"
              title="Upload supplier Excel sheet"
            >
              <span>📊</span>
              <span>Upload Excel</span>
            </button>
          )}

          {/* 3. Regular Add Supplier Button */}
          {canManage && (
            <button
              type="button"
              onClick={handleOpenAddSupplierModal}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-lg shadow-xs transition flex items-center gap-1 cursor-pointer text-xs sm:text-sm whitespace-nowrap shrink-0"
            >
              <span className="text-base leading-none font-bold">+</span>
              <span>Add Supplier</span>
            </button>
          )}
        </div>
      </div>

      {/* Supplier Notifications */}
      {supplierSuccessMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs sm:text-sm font-medium animate-in fade-in">
          ✓ {supplierSuccessMsg}
        </div>
      )}
      {supplierError && !isSupplierModalOpen && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs sm:text-sm font-medium">
          ⚠ {supplierError}
        </div>
      )}

      {/* Suppliers Search & Filters */}
      <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
        <div className="relative flex-1">
          <input
            type="text"
            placeholder="Search supplier, contact, phone, GSTIN..."
            value={supplierSearch}
            onChange={(e) => setSupplierSearch(e.target.value)}
            className="w-full h-8 sm:h-9 pl-7 pr-7 border border-slate-300 rounded-lg text-xs font-medium focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-slate-50/50"
          />
          <span className="absolute left-2 top-2 text-xs text-slate-400">🔍</span>
          {supplierSearch && (
            <button
              type="button"
              onClick={() => setSupplierSearch('')}
              className="absolute right-2 top-2 text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        {/* Filter Pills */}
        <div className="flex gap-1 overflow-x-auto no-scrollbar whitespace-nowrap py-0.5">
          <button
            type="button"
            onClick={() => setSupplierStatusFilter('all')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
              supplierStatusFilter === 'all'
                ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
            }`}
          >
            All ({allSuppliers.length})
          </button>
          <button
            type="button"
            onClick={() => setSupplierStatusFilter('active')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 cursor-pointer shrink-0 ${
              supplierStatusFilter === 'active'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
            }`}
          >
            <span>🟢</span> Active ({allSuppliers.filter((s) => s.active !== false).length})
          </button>
          <button
            type="button"
            onClick={() => setSupplierStatusFilter('inactive')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
              supplierStatusFilter === 'inactive'
                ? 'bg-slate-700 text-white border-slate-700 shadow-xs'
                : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
            }`}
          >
            Inactive ({allSuppliers.filter((s) => s.active === false).length})
          </button>
        </div>
      </div>

      {/* Suppliers Table & Cards */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Desktop View */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase text-[10px] tracking-wider">
                <th className="py-2.5 px-3">Code</th>
                <th className="py-2.5 px-3">Company / Supplier Name</th>
                <th className="py-2.5 px-3">Contact Person</th>
                <th className="py-2.5 px-3">Phone / Mobile</th>
                <th className="py-2.5 px-3">Address</th>
                <th className="py-2.5 px-3">GST No</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                {canManage && <th className="py-2.5 px-3 text-center w-14">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingSuppliers ? (
                <tr>
                  <td colSpan={canManage ? 8 : 7} className="py-10 text-center text-slate-400">
                    Loading suppliers...
                  </td>
                </tr>
              ) : filteredSuppliers.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 8 : 7} className="py-8 text-center text-slate-400">
                    No suppliers found matching your filters.
                  </td>
                </tr>
              ) : (
                filteredSuppliers.map((s) => (
                  <tr key={s._id} className="hover:bg-slate-50/80 transition">
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-600 whitespace-nowrap">
                      {s.code}
                    </td>
                    <td className="py-2.5 px-3 font-bold text-slate-900">
                      <div>{s.name}</div>
                      {s.email && (
                        <div className="text-[10px] font-normal text-slate-400">{s.email}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {s.contactPerson || <span className="text-slate-400">--</span>}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 font-medium whitespace-nowrap">
                      {s.mobile ? (
                        <a href={`tel:${s.mobile}`} className="hover:text-emerald-700">
                          📞 {s.mobile}
                        </a>
                      ) : (
                        <span className="text-slate-400">--</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 text-[11px] max-w-xs truncate">
                      {s.address || <span className="text-slate-400">No address</span>}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                      {s.gstin ? (
                        <span className="font-semibold text-slate-800 tracking-wide bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                          {s.gstin}
                        </span>
                      ) : (
                        <span className="text-slate-400">--</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          s.active !== false
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {s.active !== false ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canManage && (
                      <td className="py-2.5 px-3 text-center">
                        <div className="relative inline-block text-left">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenSupplierMenuId(openSupplierMenuId === s._id ? null : s._id);
                            }}
                            className="w-7 h-7 inline-flex items-center justify-center rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 transition cursor-pointer text-base font-bold leading-none"
                            title="Actions"
                          >
                            <span className="block mb-0.5 font-mono">⋮</span>
                          </button>

                          {openSupplierMenuId === s._id && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-0 top-full mt-1 w-36 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100 text-left"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenSupplierMenuId(null);
                                  handleOpenEditSupplierModal(s);
                                }}
                                className="w-full text-left px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer transition"
                              >
                                <span>✏️</span>
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenSupplierMenuId(null);
                                  handleToggleSupplierStatus(s);
                                }}
                                className={`w-full text-left px-3 py-1.5 text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${
                                  s.active !== false
                                    ? 'text-rose-600 hover:bg-rose-50'
                                    : 'text-emerald-600 hover:bg-emerald-50'
                                }`}
                              >
                                <span>{s.active !== false ? '🚫' : '🟢'}</span>
                                <span>{s.active !== false ? 'Deactivate' : 'Activate'}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile View */}
        <div className="sm:hidden divide-y divide-slate-100">
          {loadingSuppliers ? (
            <div className="p-6 text-center text-xs text-slate-400">Loading suppliers...</div>
          ) : filteredSuppliers.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No suppliers found matching your filters.
            </div>
          ) : (
            filteredSuppliers.map((s) => {
              const hasContact = Boolean(s.contactPerson);
              const hasPhone = Boolean(s.mobile);
              const hasAddress = Boolean(s.address);
              const isActive = s.active !== false;

              return (
                <div key={s._id} className="p-2.5 space-y-1.5 hover:bg-slate-50/80 transition">
                  {/* Row 1: Name, Code & Status / Actions */}
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="min-w-0 flex items-center gap-1.5 flex-1">
                      <h4 className="font-bold text-xs text-slate-900 truncate">{s.name}</h4>
                      {s.code && (
                        <span className="font-mono text-[9px] bg-slate-100 text-slate-500 px-1 py-0.2 rounded border border-slate-200 shrink-0">
                          {s.code}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold shrink-0 ${
                          isActive
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {isActive ? 'Active' : 'Inactive'}
                      </span>

                      {canManage && (
                        <div className="relative inline-block text-left ml-0.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenSupplierMenuId(
                                openSupplierMenuId === `m_${s._id}` ? null : `m_${s._id}`
                              );
                            }}
                            className="w-6 h-6 inline-flex items-center justify-center rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 transition cursor-pointer text-base font-bold leading-none"
                            title="Actions"
                          >
                            <span className="block mb-0.5 font-mono">⋮</span>
                          </button>

                          {openSupplierMenuId === `m_${s._id}` && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-0 top-full mt-1 w-36 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100 text-left"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenSupplierMenuId(null);
                                  handleOpenEditSupplierModal(s);
                                }}
                                className="w-full text-left px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer transition"
                              >
                                <span>✏️</span>
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenSupplierMenuId(null);
                                  handleToggleSupplierStatus(s);
                                }}
                                className={`w-full text-left px-3 py-1.5 text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${
                                  isActive
                                    ? 'text-rose-600 hover:bg-rose-50'
                                    : 'text-emerald-600 hover:bg-emerald-50'
                                }`}
                              >
                                <span>{isActive ? '🚫' : '🟢'}</span>
                                <span>{isActive ? 'Deactivate' : 'Activate'}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Row 2: Contact, Phone, GSTIN */}
                  {(hasContact || hasPhone || s.gstin) && (
                    <div className="flex items-center gap-3 text-[10px] text-slate-600 flex-wrap">
                      {hasContact && (
                        <span className="flex items-center gap-1">
                          <span className="text-slate-400">👤</span>
                          <span className="font-medium text-slate-700">{s.contactPerson}</span>
                        </span>
                      )}
                      {hasPhone && (
                        <a
                          href={`tel:${s.mobile}`}
                          className="flex items-center gap-1 text-emerald-700 font-medium hover:underline"
                        >
                          <span>📞</span>
                          <span>{s.mobile}</span>
                        </a>
                      )}
                      {s.gstin && (
                        <span className="flex items-center gap-1 font-mono font-bold text-slate-800 bg-slate-100 px-1.5 py-0.2 rounded border border-slate-200">
                          <span className="text-slate-400 font-sans font-normal">GST:</span>
                          <span>{s.gstin}</span>
                        </span>
                      )}
                    </div>
                  )}

                  {/* Row 3: Address */}
                  {hasAddress && (
                    <div className="text-[10px] text-slate-500 bg-slate-50 px-2 py-1 rounded border border-slate-100 truncate flex items-center gap-1">
                      <span>📍</span>
                      <span className="truncate">{s.address}</span>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Supplier Add / Edit Modal */}
      {isSupplierModalOpen && (
        <div
          onClick={handleCloseSupplierModal}
          className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/50 backdrop-blur-xs overflow-y-auto cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-100 cursor-default"
          >
            <div className="px-4 py-3 bg-emerald-600 text-white flex justify-between items-center">
              <div className="flex items-center gap-2">
                <span className="text-xl">🏭</span>
                <h3 className="text-sm font-bold">
                  {editingSupplierId ? 'Edit Supplier' : 'Add New Supplier'}
                </h3>
              </div>
              <button
                type="button"
                onClick={handleCloseSupplierModal}
                className="text-white/80 hover:text-white text-lg font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitSupplier} className="p-4 space-y-3">
              {supplierError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs font-medium">
                  ⚠ {supplierError}
                </div>
              )}

              <div>
                <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                  Supplier / Company Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g. Kamdhenu Agro Industries"
                  value={supplierFormData.name}
                  onChange={(e) =>
                    setSupplierFormData({ ...supplierFormData, name: e.target.value })
                  }
                  className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Contact Person <span className="text-slate-400 font-normal">(opt)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Rajesh Kumar"
                    value={supplierFormData.contactPerson}
                    onChange={(e) =>
                      setSupplierFormData({
                        ...supplierFormData,
                        contactPerson: e.target.value,
                      })
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Email <span className="text-slate-400 font-normal">(opt)</span>
                  </label>
                  <input
                    type="email"
                    placeholder="e.g. sales@vendor.com"
                    value={supplierFormData.email}
                    onChange={(e) =>
                      setSupplierFormData({ ...supplierFormData, email: e.target.value })
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Phone / Mobile <span className="text-slate-400 font-normal">(opt)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 9876543210"
                    value={supplierFormData.mobile}
                    onChange={(e) =>
                      setSupplierFormData({ ...supplierFormData, mobile: e.target.value })
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    GST No / GSTIN <span className="text-slate-400 font-normal">(opt)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 09ABCDE1234F1Z5"
                    value={supplierFormData.gstin}
                    onChange={(e) =>
                      setSupplierFormData({
                        ...supplierFormData,
                        gstin: e.target.value.toUpperCase(),
                      })
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-mono uppercase focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                  Office / Warehouse Address <span className="text-slate-400 font-normal">(opt)</span>
                </label>
                <textarea
                  rows="2"
                  placeholder="e.g. Plot 12, Industrial Area, Karnal, Haryana"
                  value={supplierFormData.address}
                  onChange={(e) =>
                    setSupplierFormData({ ...supplierFormData, address: e.target.value })
                  }
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleCloseSupplierModal}
                  className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingSupplier}
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  {submittingSupplier
                    ? 'Saving...'
                    : editingSupplierId
                      ? 'Update Supplier'
                      : 'Save Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Excel Import Preview Modal */}
      {isBulkImportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-3.5 bg-slate-900 text-white flex justify-between items-center">
              <div>
                <h3 className="font-bold text-sm">📊 Import Suppliers Preview</h3>
                <p className="text-xs text-slate-300">
                  Found {importPreview.length} supplier(s) ready to import
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBulkImportOpen(false)}
                className="text-slate-400 hover:text-white text-lg p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-700 font-bold">
                    <th className="p-2 border">#</th>
                    <th className="p-2 border">Supplier Name</th>
                    <th className="p-2 border">Contact</th>
                    <th className="p-2 border">Mobile</th>
                    <th className="p-2 border">GSTIN</th>
                  </tr>
                </thead>
                <tbody>
                  {importPreview.slice(0, 50).map((s, idx) => (
                    <tr key={idx} className="hover:bg-slate-50">
                      <td className="p-2 border text-slate-400">{idx + 1}</td>
                      <td className="p-2 border font-bold text-slate-800">{s.name}</td>
                      <td className="p-2 border text-slate-600">{s.contactPerson || '—'}</td>
                      <td className="p-2 border text-slate-600">{s.mobile || '—'}</td>
                      <td className="p-2 border font-mono text-slate-600">{s.gstin || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {importPreview.length > 50 && (
                <p className="text-center text-xs text-slate-400 mt-2">
                  ...and {importPreview.length - 50} more suppliers
                </p>
              )}
            </div>

            <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsBulkImportOpen(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-lg transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isImporting}
                onClick={handleConfirmImport}
                className="px-5 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isImporting
                  ? 'Saving to Database...'
                  : `Confirm & Save (${importPreview.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
