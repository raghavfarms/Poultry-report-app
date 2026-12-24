import { useState, useEffect, Fragment } from 'react';
import { bulkImportFormulationsApi } from '../api/feedFormulationApi.js';
import { FEED_TYPE_OPTIONS } from '../constants/feedStages.js';
import { parseFormulationWorkbookSheet } from '../utils/formulationExcel.js';

const FARMS = ['Raghav', 'Sanjana', 'All Farms'];

export default function FeedFormulationImportModal({
  isOpen,
  onClose,
  workbook = null,
  sheetNames = [],
  initialSheetName = '',
  initialRecipes = [],
  masterItems = [],
  existingFormulations = [],
  allFlocks = [],
  onImported,
}) {
  const [selectedSheet, setSelectedSheet] = useState(initialSheetName);
  const [recipes, setRecipes] = useState([]);
  const [expandedId, setExpandedId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setSelectedSheet(initialSheetName);
      setRecipes(initialRecipes.map((r) => ({ ...r })));
      setExpandedId(null);
      setError('');
    }
  }, [isOpen, initialSheetName, initialRecipes]);

  const handleSheetChange = (nextSheet) => {
    setSelectedSheet(nextSheet);
    if (!workbook) return;
    try {
      setError('');
      const parsed = parseFormulationWorkbookSheet(workbook, nextSheet, {
        masterItems,
        existingFormulations,
        allFlocks,
      });
      setRecipes(parsed.recipes);
      setExpandedId(null);
    } catch (err) {
      setRecipes([]);
      setError(err?.message || `No recipe blocks found on sheet "${nextSheet}"`);
    }
  };

  if (!isOpen) return null;

  const selectedRecipes = recipes.filter((r) => r.selected && !r.isDuplicate && !r.hasNoItems);
  const readyCount = recipes.filter((r) => !r.isDuplicate && !r.hasNoItems).length;
  const duplicateCount = recipes.filter((r) => r.isDuplicate).length;

  const toggleSelect = (id) => {
    setRecipes((prev) =>
      prev.map((r) => (r.id === id ? { ...r, selected: !r.selected } : r))
    );
  };

  const toggleSelectAll = (checked) => {
    setRecipes((prev) =>
      prev.map((r) =>
        r.isDuplicate || r.hasNoItems ? r : { ...r, selected: checked }
      )
    );
  };

  const updateRecipeField = (id, field, value) => {
    setRecipes((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const next = { ...r, [field]: value };
        if (field === 'feedType' && value === 'MALE FEED') {
          next.consumedBy = 'MALE';
        }
        return next;
      })
    );
  };

  const handleConfirm = async () => {
    if (selectedRecipes.length === 0) {
      setError('Select at least one valid formulation to import.');
      return;
    }

    try {
      setSaving(true);
      setError('');
      const payload = selectedRecipes.map((r) => ({
        feedName: r.feedName,
        farm: r.farm,
        feedType: r.feedType,
        consumedBy: r.feedType === 'MALE FEED' ? 'MALE' : r.consumedBy,
        flockName: r.flockName,
        targetBatchSize: r.targetBatchSize,
        notes: r.notes,
        items: r.items,
      }));
      const res = await bulkImportFormulationsApi(payload);
      onImported?.(res);
      onClose();
    } catch (err) {
      setError(err?.message || 'Failed to import formulations');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 sm:p-4 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 bg-slate-900 text-white flex justify-between items-center shrink-0">
          <div>
            <h3 className="font-bold text-sm sm:text-base flex items-center gap-2">
              <span>📊</span>
              <span>Import Feed Formulations Preview</span>
            </h3>
            <p className="text-[11px] text-slate-300 mt-0.5 flex flex-wrap items-center gap-2">
              <span>
                Sheet:{' '}
                {sheetNames.length > 1 ? (
                  <select
                    value={selectedSheet}
                    onChange={(e) => handleSheetChange(e.target.value)}
                    className="ml-1 bg-slate-800 border border-slate-600 text-emerald-300 font-mono text-[11px] rounded px-1.5 py-0.5 focus:outline-none cursor-pointer"
                  >
                    {sheetNames.map((sn) => (
                      <option key={sn} value={sn}>
                        {sn}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-mono text-emerald-300">{selectedSheet || 'Excel'}</span>
                )}
              </span>
              <span>•</span>
              <span>
                {recipes.length} recipe(s) detected ({readyCount} ready
                {duplicateCount > 0 ? `, ${duplicateCount} duplicate skipped` : ''})
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white text-lg p-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Summary & Select All Bar */}
        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <label className="inline-flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={readyCount > 0 && selectedRecipes.length === readyCount}
              onChange={(e) => toggleSelectAll(e.target.checked)}
              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
            />
            <span>Select All Valid ({readyCount})</span>
          </label>
          <span className="text-[11px] text-slate-500">
            Tip: You can change Farm or Feed Stage inline before confirming.
          </span>
        </div>

        {/* Body Table */}
        <div className="p-3 sm:p-4 overflow-y-auto flex-1 space-y-2">
          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 px-3 py-2 rounded-lg text-xs font-semibold">
              ⚠️ {error}
            </div>
          )}

          {recipes.length === 0 ? (
            <div className="text-center py-10 text-sm text-slate-500">
              No recipe columns with a Feed Name were found in the uploaded sheet.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-700 font-bold text-[11px] uppercase">
                    <th className="p-2.5 border-b text-center w-9">Pick</th>
                    <th className="p-2.5 border-b">Formulation Name</th>
                    <th className="p-2.5 border-b">Farm</th>
                    <th className="p-2.5 border-b">Feed Stage</th>
                    <th className="p-2.5 border-b">Birds / Flock</th>
                    <th className="p-2.5 border-b text-center">Items</th>
                    <th className="p-2.5 border-b text-right">Total (kg)</th>
                    <th className="p-2.5 border-b text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recipes.map((r) => {
                    const disabled = r.isDuplicate || r.hasNoItems;
                    const isExpanded = expandedId === r.id;
                    const diff = Math.abs(r.totalWeight - r.targetBatchSize);

                    return (
                      <Fragment key={r.id}>
                        <tr
                          className={
                            disabled
                              ? 'bg-slate-50/70 opacity-65'
                              : r.selected
                                ? 'bg-emerald-50/30 hover:bg-emerald-50/50'
                                : 'hover:bg-slate-50'
                          }
                        >
                          <td className="p-2.5 text-center">
                            <input
                              type="checkbox"
                              disabled={disabled}
                              checked={r.selected}
                              onChange={() => toggleSelect(r.id)}
                              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer disabled:cursor-not-allowed"
                            />
                          </td>

                          <td className="p-2.5">
                            <div className="font-bold text-slate-800">{r.feedName}</div>
                            {r.warnings.length > 0 && !disabled && (
                              <div className="text-[10px] text-amber-700 font-medium mt-0.5">
                                ⚠️ {r.warnings.join(' ')}
                              </div>
                            )}
                          </td>

                          <td className="p-2.5">
                            <select
                              value={r.farm}
                              disabled={disabled}
                              onChange={(e) => updateRecipeField(r.id, 'farm', e.target.value)}
                              className="h-7 px-1.5 border border-slate-300 rounded text-[11px] font-bold bg-white text-slate-800 cursor-pointer disabled:bg-slate-100"
                            >
                              {FARMS.map((fm) => (
                                <option key={fm} value={fm}>
                                  {fm}
                                </option>
                              ))}
                            </select>
                          </td>

                          <td className="p-2.5">
                            <select
                              value={r.feedType}
                              disabled={disabled}
                              onChange={(e) => updateRecipeField(r.id, 'feedType', e.target.value)}
                              className="h-7 px-1.5 border border-slate-300 rounded text-[11px] font-semibold bg-white text-slate-800 cursor-pointer disabled:bg-slate-100"
                            >
                              {FEED_TYPE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.value}
                                </option>
                              ))}
                            </select>
                          </td>

                          <td className="p-2.5">
                            <div className="flex flex-col gap-0.5">
                              <span
                                className={`inline-block w-fit px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  r.consumedBy === 'MALE'
                                    ? 'bg-sky-100 text-sky-800'
                                    : r.consumedBy === 'FEMALE'
                                      ? 'bg-pink-100 text-pink-800'
                                      : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {r.consumedBy}
                              </span>
                              <span className="text-[11px] text-slate-600">{r.flockName}</span>
                            </div>
                          </td>

                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => setExpandedId(isExpanded ? null : r.id)}
                              className="text-emerald-700 hover:underline font-bold cursor-pointer"
                            >
                              {r.items.length} items {isExpanded ? '▲' : '▼'}
                            </button>
                          </td>

                          <td className="p-2.5 text-right font-mono font-bold">
                            <span
                              className={
                                diff <= 0.05 ? 'text-emerald-700' : 'text-amber-700'
                              }
                            >
                              {r.totalWeight}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {' '}
                              / {r.targetBatchSize}
                            </span>
                          </td>

                          <td className="p-2.5 text-center">
                            {r.isDuplicate ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700">
                                Already Exists
                              </span>
                            ) : r.hasNoItems ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700">
                                0 Matched Items
                              </span>
                            ) : r.unmatchedIngredients.length > 0 ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                                Partial Match
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                Ready
                              </span>
                            )}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr key={`${r.id}-details`} className="bg-slate-50">
                            <td colSpan={8} className="p-3">
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
                                {r.items.map((it) => (
                                  <div
                                    key={it.itemId}
                                    className="flex justify-between bg-white px-2 py-1 rounded border border-slate-200"
                                  >
                                    <span className="truncate font-medium text-slate-700 pr-2">
                                      {it.itemName}
                                    </span>
                                    <span className="font-mono font-bold text-slate-900 shrink-0">
                                      {it.quantity} {it.uom}
                                    </span>
                                  </div>
                                ))}
                              </div>
                              {r.unmatchedIngredients.length > 0 && (
                                <div className="mt-2 text-[11px] text-rose-700 font-semibold">
                                  Unmatched (not in Master):{' '}
                                  {r.unmatchedIngredients
                                    .map((u) => `${u.name} (${u.quantity} kg)`)
                                    .join(', ')}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-lg transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || selectedRecipes.length === 0}
            onClick={handleConfirm}
            className="px-5 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            {saving
              ? 'Importing Formulations...'
              : `Confirm & Import (${selectedRecipes.length})`}
          </button>
        </div>
      </div>
    </div>
  );
}
