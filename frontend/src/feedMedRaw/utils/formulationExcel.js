import * as XLSX from 'xlsx';
import XLSXStyle from 'xlsx-js-style';
import { FEED_TYPE_OPTIONS, normalizeMatchKey } from '../constants/feedStages.js';

const BLACK_THIN = { style: 'thin', color: { rgb: '000000' } };
const BLACK_MEDIUM = { style: 'medium', color: { rgb: '000000' } };
const YELLOW_FILL = { patternType: 'solid', fgColor: { rgb: 'FFFF00' } };

function makeBoxBorder({ top = false, bottom = false, left = false, right = false, headerBottom = false } = {}) {
  return {
    top: top ? BLACK_MEDIUM : BLACK_THIN,
    bottom: bottom || headerBottom ? BLACK_MEDIUM : BLACK_THIN,
    left: left ? BLACK_MEDIUM : BLACK_THIN,
    right: right ? BLACK_MEDIUM : BLACK_THIN,
  };
}

function styledCell(value, style = {}, opts = {}) {
  const cell = { v: value ?? '', t: opts.t || (typeof value === 'number' ? 'n' : 's'), s: style };
  if (opts.f) cell.f = opts.f;
  return cell;
}

const VALID_FARMS = ['Raghav', 'Sanjana', 'All Farms'];
const VALID_CONSUMED_BY = ['ALL BIRDS', 'FEMALE', 'MALE'];

// Order standard poultry ingredients first (matching Add Formulation modal), then remaining items alphabetically
const STANDARD_INGREDIENT_ORDER = [
  'Maize',
  'soya',
  'DORB',
  'Marble Powder',
  'Marble Chips',
  'Fish Oil',
  'DCP',
  'Phytase',
  'Salt',
  'Soda',
  'DL - Methionine (DLM)',
  'Lysine',
  'Choline Chloride',
  'Vit. Premix',
  'TM - Altech',
  'Toxisorb',
  'Biofix',
  'Amlycure',
  'Biortronic',
  'HYD',
  'Gallipro',
  'Nargomune',
  'Nausadar',
  'Nspzyme (Kenzyme)',
];

// Helpful aliases matching common spellings in farm Excel sheets
const INGREDIENT_ALIASES = {
  sodameetha: 'soda',
  soya46: 'soya',
  biotronic: 'biortronic',
  dlmethionine: 'dlmethioninedlm',
  dlmethioninedlm: 'dlmethioninedlm',
  dlm: 'dlmethioninedlm',
  cholinechloride60: 'cholinechloride',
  amlycuredsliver: 'amlycure',
  amlycurelivertonic: 'amlycure',
  liv52: 'amlycure',
  kenzyme: 'nspzymekenzyme',
  nspzyme: 'nspzymekenzyme',
  bambercine: 'bambercinplus',
  bambercin: 'bambercinplus',
  oregostim: 'oregostimpwd',
  orego: 'oregostimpwd',
  oregostimpdr: 'oregostimpwd',
  breedonactivinm: 'breedon',
  activinm: 'breedon',
};

function orderMasterItemsForTemplate(masterItems = []) {
  const active = masterItems.filter((item) => item.isActive !== false);
  const rankMap = new Map(
    STANDARD_INGREDIENT_ORDER.map((name, idx) => [normalizeMatchKey(name), idx])
  );

  return [...active].sort((a, b) => {
    const aKey = normalizeMatchKey(a.name);
    const bKey = normalizeMatchKey(b.name);
    const aRank = rankMap.has(aKey) ? rankMap.get(aKey) : 999;
    const bRank = rankMap.has(bKey) ? rankMap.get(bKey) : 999;
    if (aRank !== bRank) return aRank - bRank;
    if ((a.itemType || '') !== (b.itemType || '')) {
      return a.itemType === 'Raw Material' ? -1 : 1;
    }
    return (a.name || '').localeCompare(b.name || '');
  });
}

function stripNonAscii(str = '') {
  return String(str)
    .replace(/\([^)]*[^\x00-\x7F]+[^)]*\)/g, '')
    .replace(/[^\x00-\x7F]+/g, ' ')
    .trim();
}

function matchMasterItemByName(rawName, masterItems = []) {
  const stripped = stripNonAscii(rawName);
  const clean = normalizeMatchKey(stripped);
  if (!clean) return null;

  const aliased = INGREDIENT_ALIASES[clean] || clean;
  // Always prefer active master items before falling back to inactive items
  const activeOnly = masterItems.filter((m) => m.isActive !== false);
  const pools = activeOnly.length > 0 ? [activeOnly, masterItems] : [masterItems];

  for (const pool of pools) {
    // 1. Exact name or alias match
    let found = pool.find((m) => {
      const mKey = normalizeMatchKey(m.name);
      const aKey = normalizeMatchKey(m.aliasName);
      return mKey === clean || mKey === aliased || (aKey && (aKey === clean || aKey === aliased));
    });
    if (found) return found;

    // 2. Partial inclusion match (avoid short false positives)
    if (aliased.length >= 3) {
      found = pool.find((m) => {
        const mKey = normalizeMatchKey(m.name);
        const aKey = normalizeMatchKey(m.aliasName);
        return (
          (mKey.length >= 3 && (mKey.includes(aliased) || aliased.includes(mKey))) ||
          (aKey && aKey.length >= 3 && (aKey.includes(aliased) || aliased.includes(aKey)))
        );
      });
      if (found) return found;
    }
  }

  return null;
}

function normalizeFarmValue(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (!val) return '';
  if (val.includes('raghav')) return 'Raghav';
  if (val.includes('sanjana')) return 'Sanjana';
  if (val.includes('all') || val.includes('both') || val.includes('shared')) return 'All Farms';
  return '';
}

function normalizeFeedTypeValue(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  const upper = val.toUpperCase();

  const exact = FEED_TYPE_OPTIONS.find(
    (opt) => opt.value === upper || opt.label.toUpperCase() === upper
  );
  if (exact) return exact.value;

  const key = normalizeMatchKey(val);
  if (key.includes('malefeed') || key === 'male') return 'MALE FEED';
  if (key.includes('chick')) return 'CHICKS';
  if (key.includes('grower')) return 'GROWER';
  if (key.includes('developer') || key.includes('dev')) return 'DEVELOPER';
  if (key.includes('prebreeder')) return 'PRE-BREEDER';
  if (key.includes('phase1') || key.includes('p1')) return 'PHASE-1';
  if (key.includes('phase2') || key.includes('p2')) return 'PHASE-2';
  if (key.includes('phase3') || key.includes('p3')) return 'PHASE-3';
  if (key.includes('phase4') || key.includes('p4')) return 'PHASE-4';
  if (upper === 'OTHER') return 'OTHER';
  return '';
}

function normalizeConsumedByValue(raw, feedType) {
  if (feedType === 'MALE FEED') return 'MALE';
  const cleaned = stripNonAscii(raw).toUpperCase();
  if (cleaned.includes('FEMALE')) return 'FEMALE';
  if (cleaned.includes('MALE')) return 'MALE';
  if (cleaned.includes('ALL')) return 'ALL BIRDS';
  return 'ALL BIRDS';
}

function extractFlockFromText(text = '', allFlocks = []) {
  const cleaned = String(text || '').trim();
  if (!cleaned || normalizeMatchKey(cleaned) === 'allflocks') return 'All Flocks';

  // Match explicit active flock name anywhere inside block title (e.g. "RAGHAV BP-16 (SHED 2+ 4)" -> "BP16")
  const textKey = normalizeMatchKey(cleaned);
  for (const fl of allFlocks) {
    const fKey = normalizeMatchKey(fl.flockName);
    if (fKey && fKey.length >= 3 && textKey.includes(fKey)) {
      return fl.flockName;
    }
  }

  // Fallback regex for common codes like BP-11, BP16, BR-15
  const codeMatch = cleaned.match(/\b(B[PR]\s*-?\s*\d+)\b/i);
  if (codeMatch) {
    return codeMatch[1].replace(/\s|-/g, '').toUpperCase();
  }

  return normalizeMatchKey(cleaned) === 'allflocks' ? 'All Flocks' : cleaned;
}

/**
 * Generates & downloads a side-by-side 3-column matrix Excel template matching
 * Sir's formulation sheet structure:
 *   Block header (Title merged across S No. | Name | QUANTITY)
 *   Metadata rows (Farm | Stage | Flock / Consumed By | Batch kg)
 *   S No. | Name | QUANTITY
 *   1..N Master ingredients + live =SUM(...) TOTAL row
 * Each recipe block is separated by 1 empty spacer column.
 */
export function downloadFormulationTemplateExcel({ masterItems = [], activeFlocks = [] }) {
  const orderedItems = orderMasterItemsForTemplate(masterItems);

  const sampleRecipes = [
    {
      feedName: 'RAGHAV BP-16 PHASE-2',
      farm: 'Raghav',
      feedType: 'PHASE-2',
      flockName: 'BP16',
      consumedBy: 'FEMALE',
      batchSize: 1000,
      notes: '',
      qtys: {
        maize: 690,
        soya: 130,
        dorb: 123.05,
        marblepowder: 30,
        dcp: 11,
        phytase: 0.1,
        salt: 2.5,
        soda: 1.5,
        dlmethioninedlm: 1.2,
        lysine: 0.6,
        cholinechloride: 2,
        vitpremix: 1.2,
        tmaltech: 1,
        toxisorb: 0.75,
        biofix: 0.75,
        amlycure: 0.5,
        biortronic: 1.5,
        hyd: 0.25,
        nausadar: 0.5,
        oregostimpwd: 0.5,
        gallipro: 0.25,
        nargomune: 0.5,
        bambercinplus: 0.35,
      },
    },
    {
      feedName: 'RAGHAV BP-15 PHASE-3',
      farm: 'Raghav',
      feedType: 'PHASE-3',
      flockName: 'BP15',
      consumedBy: 'FEMALE',
      batchSize: 1000,
      notes: '',
      qtys: {
        maize: 730,
        soya: 80,
        dorb: 134.65,
        marblepowder: 30,
        dcp: 10,
        phytase: 0.1,
        salt: 2.5,
        soda: 1.5,
        dlmethioninedlm: 0.6,
        lysine: 0.6,
        cholinechloride: 2,
        vitpremix: 1.2,
        tmaltech: 1,
        toxisorb: 0.75,
        biofix: 0.75,
        amlycure: 0.5,
        biortronic: 1.5,
        hyd: 0.25,
        nausadar: 0.5,
        oregostimpwd: 0.5,
        gallipro: 0.25,
        nargomune: 0.5,
        bambercinplus: 0.35,
      },
    },
    {
      feedName: 'RAGHAV MALE FEED',
      farm: 'Raghav',
      feedType: 'MALE FEED',
      flockName: 'All Flocks',
      consumedBy: 'MALE',
      batchSize: 1000,
      notes: '28 Weeks till End',
      qtys: {
        maize: 645,
        soya: 85,
        dorb: 229.5,
        marblepowder: 14,
        dcp: 11,
        phytase: 0.1,
        salt: 2.5,
        soda: 1,
        dlmethioninedlm: 1,
        lysine: 1.5,
        cholinechloride: 2,
        vitpremix: 1.2,
        tmaltech: 1.2,
        toxisorb: 0.75,
        biofix: 0.75,
        amlycure: 0.5,
        biortronic: 1,
        hyd: 0.25,
        nausadar: 0.5,
        gallipro: 0.25,
        nargomune: 0.5,
        breedon: 0.5,
      },
    },
  ];

  // Build rows with Col A left margin, and 4 columns per recipe block (3 data + 1 spacer)
  const totalDataRows = orderedItems.length;
  const firstIngRowNum = 5; // 1-indexed Excel row for first ingredient
  const lastIngRowNum = firstIngRowNum + totalDataRows - 1;
  const totalRowsCount = firstIngRowNum + totalDataRows + 1; // +1 for TOTAL row

  const grid = Array.from({ length: totalRowsCount }, () => ['']);

  // Row 1 (idx 0): Friendly one-line instruction
  grid[0][1] = styledCell(
    'Edit blocks below or copy a 3-column block with 1 blank spacer column between recipes. Total = 1000 kg (See Valid_Values_Guide tab).',
    { font: { italic: true, sz: 10, color: { rgb: '475569' } } }
  );

  const merges = [{ s: { r: 0, c: 1 }, e: { r: 0, c: 12 } }];
  const colsConfig = [{ wch: 3 }]; // Col A small left margin

  sampleRecipes.forEach((recipe, blockIdx) => {
    const startCol = 1 + blockIdx * 4; // B (1), F (5), J (9)

    // Merge Recipe Title across all 3 columns of block
    merges.push({ s: { r: 1, c: startCol }, e: { r: 1, c: startCol + 2 } });

    // Row 2 (idx 1): Formulation Title (Bold centered, thick dark top + side borders)
    const titleFont = { name: 'Calibri', sz: 13, bold: true, color: { rgb: '000000' } };
    const titleAlign = { horizontal: 'center', vertical: 'center' };
    grid[1][startCol] = styledCell(recipe.feedName, {
      font: titleFont,
      alignment: titleAlign,
      border: makeBoxBorder({ top: true, left: true, headerBottom: true }),
    });
    grid[1][startCol + 1] = styledCell('', {
      font: titleFont,
      alignment: titleAlign,
      border: makeBoxBorder({ top: true, headerBottom: true }),
    });
    grid[1][startCol + 2] = styledCell('', {
      font: titleFont,
      alignment: titleAlign,
      border: makeBoxBorder({ top: true, right: true, headerBottom: true }),
    });

    // Row 3 (idx 2): Bright Yellow Header Strip (Farm | Feed Stage | Flock)
    const yellowStyleBase = {
      font: { name: 'Calibri', sz: 11, bold: true, color: { rgb: '000000' } },
      fill: YELLOW_FILL,
      alignment: { horizontal: 'center', vertical: 'center' },
    };
    grid[2][startCol] = styledCell(recipe.farm, {
      ...yellowStyleBase,
      border: makeBoxBorder({ left: true, headerBottom: true }),
    });
    grid[2][startCol + 1] = styledCell(recipe.feedType, {
      ...yellowStyleBase,
      border: makeBoxBorder({ headerBottom: true }),
    });
    grid[2][startCol + 2] = styledCell(recipe.flockName, {
      ...yellowStyleBase,
      border: makeBoxBorder({ right: true, headerBottom: true }),
    });

    // Row 4 (idx 3): Dark-bordered Column Headers (S No. | Name | FEMALE/MALE/QUANTITY)
    const colHdrBase = {
      font: { name: 'Calibri', sz: 11, bold: true, color: { rgb: '000000' } },
      alignment: { horizontal: 'center', vertical: 'center' },
    };
    const qtyLabel =
      recipe.consumedBy === 'MALE'
        ? 'MALE'
        : recipe.consumedBy === 'FEMALE'
          ? 'FEMALE'
          : 'QUANTITY';
    grid[3][startCol] = styledCell('S No.', {
      ...colHdrBase,
      border: makeBoxBorder({ left: true, headerBottom: true }),
    });
    grid[3][startCol + 1] = styledCell('Name', {
      ...colHdrBase,
      border: makeBoxBorder({ headerBottom: true }),
    });
    grid[3][startCol + 2] = styledCell(qtyLabel, {
      ...colHdrBase,
      border: makeBoxBorder({ right: true, headerBottom: true }),
    });

    // Ingredient rows 5 .. N
    let runningSum = 0;
    const ingFont = { name: 'Calibri', sz: 11, bold: true, color: { rgb: '000000' } };
    orderedItems.forEach((item, idx) => {
      const rIdx = 4 + idx;
      const key = normalizeMatchKey(item.name);
      const aliasedKey = INGREDIENT_ALIASES[key] || key;
      const qty =
        recipe.qtys[key] !== undefined
          ? recipe.qtys[key]
          : recipe.qtys[aliasedKey] !== undefined
            ? recipe.qtys[aliasedKey]
            : '';
      const hasQty = typeof qty === 'number';
      if (hasQty) runningSum += qty;

      grid[rIdx][startCol] = styledCell(idx + 1, {
        font: ingFont,
        alignment: { horizontal: 'center', vertical: 'center' },
        border: makeBoxBorder({ left: true }),
      });
      grid[rIdx][startCol + 1] = styledCell(item.name, {
        font: ingFont,
        alignment: { horizontal: 'center', vertical: 'center' },
        border: makeBoxBorder(),
      });
      grid[rIdx][startCol + 2] = styledCell(
        hasQty ? qty : '',
        {
          font: ingFont,
          alignment: { horizontal: 'center', vertical: 'center' },
          numFmt: '0.000',
          border: makeBoxBorder({ right: true }),
        },
        { t: hasQty ? 'n' : 's' }
      );
    });

    // Bottom TOTAL row: Bright Yellow Highlight + Dark Thick Bottom Border + Live =SUM(...)
    const qtyColLetter = XLSXStyle.utils.encode_col(startCol + 2);
    const totalRowIdx = 4 + totalDataRows;
    grid[totalRowIdx][startCol] = styledCell('', {
      font: ingFont,
      fill: YELLOW_FILL,
      border: makeBoxBorder({ top: true, bottom: true, left: true }),
    });
    grid[totalRowIdx][startCol + 1] = styledCell('TOTAL', {
      font: ingFont,
      fill: YELLOW_FILL,
      alignment: { horizontal: 'center', vertical: 'center' },
      border: makeBoxBorder({ top: true, bottom: true }),
    });
    grid[totalRowIdx][startCol + 2] = styledCell(
      Number(runningSum.toFixed(3)),
      {
        font: ingFont,
        fill: YELLOW_FILL,
        alignment: { horizontal: 'center', vertical: 'center' },
        numFmt: '0.000',
        border: makeBoxBorder({ top: true, bottom: true, right: true }),
      },
      {
        t: 'n',
        f: `SUM(${qtyColLetter}${firstIngRowNum}:${qtyColLetter}${lastIngRowNum})`,
      }
    );

    // Clean spacer gap between recipe blocks
    colsConfig.push({ wch: 8 }, { wch: 26 }, { wch: 14 }, { wch: 5 });
  });

  const wsMain = XLSXStyle.utils.aoa_to_sheet(grid);
  wsMain['!merges'] = merges;
  wsMain['!cols'] = colsConfig;
  wsMain['!rows'] = [
    { hpt: 20 },
    { hpt: 24 }, // Row 2 Title height
    { hpt: 21 }, // Row 3 Yellow Stage Strip height
    { hpt: 20 }, // Row 4 Header height
  ];

  // Sheet 2: Reference Guide for valid Farms, Stages, Consumed By & Active Flocks
  const guideHeaderStyle = {
    font: { name: 'Calibri', sz: 11, bold: true, color: { rgb: '000000' } },
    fill: YELLOW_FILL,
    alignment: { horizontal: 'center', vertical: 'center' },
    border: makeBoxBorder({ top: true, bottom: true, left: true, right: true }),
  };
  const guideRows = [
    [
      styledCell('VALID FARMS', guideHeaderStyle),
      styledCell('VALID FEED STAGES', guideHeaderStyle),
      styledCell('VALID CONSUMED BY', guideHeaderStyle),
      styledCell('ACTIVE FLOCKS (YOUR FARM)', guideHeaderStyle),
    ],
  ];
  const maxLen = Math.max(
    VALID_FARMS.length,
    FEED_TYPE_OPTIONS.length,
    VALID_CONSUMED_BY.length,
    activeFlocks.length
  );
  for (let i = 0; i < maxLen; i += 1) {
    const fl = activeFlocks[i];
    const farmLabel = fl
      ? typeof fl.farm === 'object'
        ? fl.farm?.name || 'Raghav'
        : fl.farm || 'Raghav'
      : 'Raghav';
    guideRows.push([
      VALID_FARMS[i] || '',
      FEED_TYPE_OPTIONS[i] ? `${FEED_TYPE_OPTIONS[i].value}  (${FEED_TYPE_OPTIONS[i].label})` : '',
      VALID_CONSUMED_BY[i] || '',
      fl ? `${fl.flockName} (${farmLabel} - ${fl.stage || ''})` : '',
    ]);
  }

  const wsGuide = XLSXStyle.utils.aoa_to_sheet(guideRows);
  wsGuide['!cols'] = [{ wch: 16 }, { wch: 36 }, { wch: 20 }, { wch: 34 }];

  const wb = XLSXStyle.utils.book_new();
  XLSXStyle.utils.book_append_sheet(wb, wsMain, 'Feed_Formulations');
  XLSXStyle.utils.book_append_sheet(wb, wsGuide, 'Valid_Values_Guide');
  XLSXStyle.writeFile(wb, 'Feed_Formulations_Sample_Template.xlsx');
}

/**
 * Picks the best default sheet from an uploaded Excel workbook
 * (prefers Feed_Formulations, otherwise skips Guide/reference tabs and uses latest sheet).
 */
export function getSelectableSheetNames(workbook) {
  return (workbook?.SheetNames || []).filter(
    (name) => !['validvaluesguide', 'shedcagelines'].includes(normalizeMatchKey(name))
  );
}

export function getDefaultSheetName(workbook) {
  const names = getSelectableSheetNames(workbook);
  if (names.length === 0) return workbook?.SheetNames?.[0] || '';
  const templateSheet = names.find((n) => normalizeMatchKey(n).includes('formulation'));
  if (templateSheet) return templateSheet;
  // Sir's workbooks store the latest formulation sheet last (e.g. DEC-26)
  return names[names.length - 1];
}

/**
 * Parses a specific sheet from a SheetJS workbook supporting BOTH:
 *  1) Our clean downloaded template (S No. | Name | QUANTITY side-by-side blocks)
 *  2) Sir's original Feed_Formulation(1).xlsx sheets (e.g. DEC-26, JULY-26)
 */
export function parseFormulationWorkbookSheet(
  workbook,
  targetSheetName,
  { masterItems = [], existingFormulations = [], allFlocks = [] }
) {
  const sheetName = targetSheetName || getDefaultSheetName(workbook);
  const ws = workbook.Sheets[sheetName];
  if (!ws) {
    return { sheetName, sheetNames: getSelectableSheetNames(workbook), recipes: [] };
  }

  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

  // Detect all "S No. | Name | Qty" recipe blocks across the sheet
  const blocks = [];
  for (let r = 0; r < Math.min(matrix.length, 25); r += 1) {
    const row = matrix[r] || [];
    for (let c = 0; c < row.length - 2; c += 1) {
      const colKey = normalizeMatchKey(row[c]);
      const nextKey = normalizeMatchKey(row[c + 1]);
      if ((colKey === 'sno' || colKey === 'srno') && nextKey === 'name') {
        blocks.push({ headerRowIdx: r, sNoCol: c, nameCol: c + 1, qtyCol: c + 2 });
      }
    }
  }

  if (blocks.length === 0) {
    throw new Error(
      `No "S No. | Name | QUANTITY" blocks found on sheet "${sheetName}". Try another sheet or download the Sample Excel template.`
    );
  }

  const existingNameSet = new Set(
    existingFormulations.map((f) => String(f.feedName || '').trim().toLowerCase())
  );
  const seenInUpload = new Map();
  const recipes = [];

  blocks.forEach(({ headerRowIdx, sNoCol, nameCol, qtyCol }, idx) => {
    const rowAbove1 = headerRowIdx >= 1 ? matrix[headerRowIdx - 1] || [] : [];
    const rowAbove2 = headerRowIdx >= 2 ? matrix[headerRowIdx - 2] || [] : [];
    const rowAbove3 = headerRowIdx >= 3 ? matrix[headerRowIdx - 3] || [] : [];
    const qtyHeaderText = String(matrix[headerRowIdx]?.[qtyCol] || '');

    // Check if block uses clean 2-row template header (Farm | Stage | Flock in rowAbove1)
    // OR legacy 3-row template header (Farm | Stage | Flock in rowAbove2)
    const isCleanTemplateHeader =
      Boolean(normalizeFarmValue(rowAbove1[sNoCol])) &&
      Boolean(normalizeFeedTypeValue(rowAbove1[nameCol]));
    const isLegacyTemplateHeader =
      !isCleanTemplateHeader &&
      Boolean(normalizeFarmValue(rowAbove2[sNoCol])) &&
      Boolean(normalizeFeedTypeValue(rowAbove2[nameCol]));

    let feedName = '';
    let farm = '';
    let farmExplicit = false;
    let feedType = '';
    let consumedBy = 'ALL BIRDS';
    let flockName = 'All Flocks';
    let targetBatchSize = 1000;
    let notes = '';

    if (isCleanTemplateHeader) {
      feedName = String(rowAbove2[sNoCol] || rowAbove2[nameCol] || '').trim();
      farm = normalizeFarmValue(rowAbove1[sNoCol]) || 'Raghav';
      farmExplicit = true;
      feedType = normalizeFeedTypeValue(rowAbove1[nameCol]) || 'PHASE-2';
      flockName = extractFlockFromText(rowAbove1[qtyCol], allFlocks);
      consumedBy = normalizeConsumedByValue(qtyHeaderText, feedType);
      targetBatchSize = 1000;
    } else if (isLegacyTemplateHeader) {
      feedName = String(rowAbove3[sNoCol] || '').trim();
      farm = normalizeFarmValue(rowAbove2[sNoCol]) || 'Raghav';
      farmExplicit = true;
      feedType = normalizeFeedTypeValue(rowAbove2[nameCol]) || 'PHASE-2';
      flockName = extractFlockFromText(rowAbove2[qtyCol], allFlocks);
      consumedBy = normalizeConsumedByValue(rowAbove1[sNoCol], feedType);
      const parsedBatch = Number(rowAbove1[nameCol]);
      targetBatchSize = parsedBatch > 0 ? parsedBatch : 1000;
      notes = String(rowAbove1[qtyCol] || '').trim();
    } else {
      // Sir's native sheet header: rowAbove2 has Title, rowAbove1 has Stage
      const rawTitle = String(rowAbove2[sNoCol] || rowAbove2[nameCol] || '').trim();
      const rawStage = String(rowAbove1[sNoCol] || rowAbove1[nameCol] || '').trim();

      feedType = normalizeFeedTypeValue(rawStage) || normalizeFeedTypeValue(rawTitle) || 'PHASE-2';
      const detectedFarm = normalizeFarmValue(rawTitle);
      farm = detectedFarm || 'Raghav';
      farmExplicit = Boolean(detectedFarm);
      consumedBy = normalizeConsumedByValue(qtyHeaderText || rawStage, feedType);
      flockName = extractFlockFromText(rawTitle, allFlocks);

      feedName = rawTitle || `Formulation ${idx + 1}`;
      if (rawStage && !normalizeMatchKey(feedName).includes(normalizeMatchKey(feedType))) {
        feedName = `${feedName} (${feedType})`;
      }
    }

    if (!feedName) return;

    // Ensure two blocks in the same sheet don't accidentally get identical feedName
    const baseKey = feedName.toLowerCase();
    const count = (seenInUpload.get(baseKey) || 0) + 1;
    seenInUpload.set(baseKey, count);
    if (count > 1) {
      feedName = `${feedName} #${count}`;
    }

    const items = [];
    const unmatchedIngredients = [];

    for (let r = headerRowIdx + 1; r < matrix.length; r += 1) {
      const row = matrix[r] || [];
      const ingName = String(row[nameCol] || '').trim();
      if (!ingName) continue;
      if (ingName.toLowerCase() === 'total') break;

      const rawQty = row[qtyCol];
      if (rawQty === '' || rawQty === null || rawQty === undefined) continue;
      const qty = Number(rawQty);
      if (!Number.isFinite(qty) || qty <= 0) continue;

      const matched = matchMasterItemByName(ingName, masterItems);
      if (!matched) {
        unmatchedIngredients.push({ name: stripNonAscii(ingName) || ingName, quantity: qty });
        continue;
      }

      const existingItem = items.find((it) => String(it.itemId) === String(matched._id));
      if (existingItem) {
        existingItem.quantity = Number((existingItem.quantity + qty).toFixed(3));
      } else {
        items.push({
          itemId: matched._id,
          itemType: matched.itemType || 'Raw Material',
          itemName: matched.name,
          quantity: Number(qty.toFixed(3)),
          percentage: Number(((qty / targetBatchSize) * 100).toFixed(2)),
          uom: matched.uom || 'kg',
        });
      }
    }

    const totalWeight = Number(
      items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0).toFixed(3)
    );
    const isDuplicate = existingNameSet.has(feedName.toLowerCase());

    const warnings = [];
    if (!farmExplicit) warnings.push(`Farm defaulted to "${farm}" — verify before saving.`);
    if (unmatchedIngredients.length > 0) {
      warnings.push(
        `${unmatchedIngredients.length} unmatched item(s): ${unmatchedIngredients
          .map((u) => u.name)
          .join(', ')}`
      );
    }
    if (Math.abs(totalWeight - targetBatchSize) > 0.05 && items.length > 0) {
      warnings.push(`Total is ${totalWeight} kg (target ${targetBatchSize} kg).`);
    }

    recipes.push({
      id: `${sheetName}-${sNoCol}-${feedName}`,
      feedName,
      farm,
      feedType,
      consumedBy,
      flockName,
      targetBatchSize,
      totalWeight,
      notes,
      items,
      unmatchedIngredients,
      isDuplicate,
      hasNoItems: items.length === 0,
      warnings,
      selected: !isDuplicate && items.length > 0,
    });
  });

  return {
    sheetName,
    sheetNames: getSelectableSheetNames(workbook),
    recipes,
  };
}

export function parseFormulationExcelFile(arrayBuffer, options = {}) {
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  const defaultSheet = getDefaultSheetName(workbook);
  return {
    workbook,
    ...parseFormulationWorkbookSheet(workbook, defaultSheet, options),
  };
}
