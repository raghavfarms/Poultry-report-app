export const FEED_TYPE_OPTIONS = [
  { value: 'CHICKS', label: 'CHICKS (0–4 Weeks)' },
  { value: 'GROWER', label: 'GROWER (5–15 Weeks)' },
  { value: 'DEVELOPER', label: 'DEVELOPER (15 Wk – 5% Prod)' },
  { value: 'PHASE-1', label: 'PHASE-1 (5% Prod – 65gm Egg)' },
  { value: 'PHASE-2', label: 'PHASE-2 (65gm – 70gm Egg)' },
  { value: 'PHASE-3', label: 'PHASE-3 (70gm+ Egg)' },
  { value: 'PHASE-4', label: 'PHASE-4 (Age 60+ Weeks)' },
  { value: 'MALE FEED', label: 'MALE FEED (28 Wks – End)' },
];

export const LEGACY_FEED_TYPE_LABELS = {
  'PRE-BREEDER': 'PRE-BREEDER',
  OTHER: 'OTHER',
};

export function getFeedTypeLabel(value) {
  const found = FEED_TYPE_OPTIONS.find((opt) => opt.value === value);
  return found ? found.label : LEGACY_FEED_TYPE_LABELS[value] || value || '—';
}

export function normalizeMatchKey(str = '') {
  return String(str).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Compute flock age in decimal weeks from Start Date to today (or End Date).
 */
export function getFlockAgeWeeks(placementDate, endDate = null) {
  if (!placementDate) return 0;
  const start = new Date(placementDate);
  if (Number.isNaN(start.getTime())) return 0;
  const ref = endDate ? new Date(endDate) : new Date();
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const refDay = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const diffDays = Math.floor((refDay - startDay) / (1000 * 60 * 60 * 24)) + 1;
  if (diffDays <= 0) return 0;
  return Number(((diffDays - 1) / 7).toFixed(2));
}

export function isMaleFeedStock(stock) {
  const f = stock?.formulation;
  if (!f) return false;
  return f.consumedBy === 'MALE' || f.feedType === 'MALE FEED';
}

/**
 * Infer expected feed stages for a flock based on its age (weeks) and stage.
 */
function getExpectedFeedTypesForFlock(flock, ageWeeks) {
  const st = (flock?.stage || '').toLowerCase();
  if (ageWeeks > 60) return ['PHASE-4', 'PHASE-3', 'PHASE-2'];
  if (st === 'laying') {
    if (ageWeeks >= 45) return ['PHASE-3', 'PHASE-2', 'PHASE-1'];
    if (ageWeeks >= 30) return ['PHASE-2', 'PHASE-1', 'PHASE-3'];
    return ['PHASE-1', 'DEVELOPER', 'PHASE-2'];
  }
  if (st === 'growing') return ['GROWER', 'DEVELOPER'];
  if (st === 'brooding') return ageWeeks <= 4 ? ['CHICKS', 'GROWER'] : ['GROWER', 'CHICKS'];

  if (ageWeeks <= 4) return ['CHICKS', 'GROWER'];
  if (ageWeeks <= 15) return ['GROWER', 'DEVELOPER'];
  if (ageWeeks <= 21) return ['DEVELOPER', 'PHASE-1'];
  return ['PHASE-1', 'PHASE-2', 'PHASE-3', 'PHASE-4'];
}

/**
 * Checks whether a prepared FINISHED_FEED stock is compatible with `flock`
 * (prevents accidentally assigning another flock's dedicated recipe like BP-15 to BP-16).
 */
export function isFeedCompatibleWithFlock(pf, flock) {
  const flockKey = normalizeMatchKey(flock?.flockName);
  if (!flockKey) return true;

  const assignedKey = normalizeMatchKey(pf?.formulation?.flockName);
  if (assignedKey && assignedKey !== 'allflocks') {
    if (assignedKey === flockKey) return true;
    // Exclude if assigned explicitly to another BP/BR flock code
    if (/^b[pr]\d+/.test(assignedKey)) return false;
  }

  const nameKey = normalizeMatchKey(pf?.formulation?.feedName);
  if (nameKey.includes(flockKey)) return true;

  // Exclude if the feed name carries another specific flock code (e.g. bp15 vs bp16)
  const embeddedCodes = nameKey.match(/b[pr]\d+/g) || [];
  if (embeddedCodes.length > 0 && !embeddedCodes.includes(flockKey)) {
    return false;
  }

  return true;
}

/**
 * Auto-select the best Female/All-Bird Feed and Male Feed (28+ weeks)
 * from prepared FINISHED_FEED stock for the selected Flock.
 */
export function autoMatchFeedsForFlock(flock, preparedFeeds = []) {
  if (!flock || !Array.isArray(preparedFeeds) || preparedFeeds.length === 0) {
    return {
      primaryFeedId: '',
      primaryReason: '',
      maleFeedId: '',
      maleReason: '',
      needsMaleFeed: false,
      ageWeeks: 0,
      allowedPrimaryFeeds: [],
      allowedMaleFeeds: [],
    };
  }

  const ageWeeks = getFlockAgeWeeks(flock.placementDate, flock.endDate);
  const flockKey = normalizeMatchKey(flock.flockName);
  const nonMaleFeeds = preparedFeeds.filter((pf) => !isMaleFeedStock(pf));
  const maleFeeds = preparedFeeds.filter((pf) => isMaleFeedStock(pf));
  const basePrimaryPool = nonMaleFeeds.length > 0 ? nonMaleFeeds : preparedFeeds;

  // Only allow feeds that match this flock or are shared across flocks
  const compatiblePrimary = basePrimaryPool.filter((pf) => isFeedCompatibleWithFlock(pf, flock));
  const compatibleMale = maleFeeds.filter((pf) => isFeedCompatibleWithFlock(pf, flock));

  // Narrow allowedPrimaryFeeds cleanly by highest matching tier so unrelated stages/flocks don't pollute UI
  const flockSpecificPrimary = flockKey
    ? compatiblePrimary.filter((pf) => {
        const fFlock = normalizeMatchKey(pf.formulation?.flockName);
        const fName = normalizeMatchKey(pf.formulation?.feedName);
        return (
          (fFlock && fFlock !== 'allflocks' && fFlock === flockKey) ||
          (flockKey.length >= 3 && fName.includes(flockKey))
        );
      })
    : [];

  const expectedTypes = getExpectedFeedTypesForFlock(flock, ageWeeks);
  const stageMatchedPrimary = compatiblePrimary.filter((pf) =>
    expectedTypes.includes(pf.formulation?.feedType)
  );

  const allowedPrimaryFeeds =
    flockSpecificPrimary.length > 0
      ? flockSpecificPrimary
      : stageMatchedPrimary.length > 0
        ? stageMatchedPrimary
        : compatiblePrimary;

  let primaryMatch = null;
  let primaryReason = '';

  // Priority 1: Exact flockName match on Formulation (ignoring hyphens/spaces, e.g. BP-16 == BP16)
  if (flockKey) {
    primaryMatch = allowedPrimaryFeeds.find((pf) => {
      const fFlock = normalizeMatchKey(pf.formulation?.flockName);
      return fFlock && fFlock !== 'allflocks' && fFlock === flockKey;
    });
    if (primaryMatch) primaryReason = `Matched flock ${flock.flockName}`;
  }

  // Priority 2: Feed Name contains the Flock Name (e.g. "RAGHAV BP-16 PHASE-2")
  if (!primaryMatch && flockKey && flockKey.length >= 3) {
    primaryMatch = allowedPrimaryFeeds.find((pf) =>
      normalizeMatchKey(pf.formulation?.feedName).includes(flockKey)
    );
    if (primaryMatch) primaryReason = `Matched name "${flock.flockName}"`;
  }

  // Priority 3: Age / Stage rule ("CHICKS 0-4w", "GROWER 5-15w", "DEVELOPER", "PHASE-4 >60w")
  if (!primaryMatch) {
    for (const fType of expectedTypes) {
      const found = allowedPrimaryFeeds.find((pf) => pf.formulation?.feedType === fType);
      if (found) {
        primaryMatch = found;
        primaryReason = `Matched stage ${fType}`;
        break;
      }
    }
  }

  // Priority 4: Fallback ONLY within this flock's narrowed pool
  if (!primaryMatch && allowedPrimaryFeeds.length > 0) {
    primaryMatch = allowedPrimaryFeeds[0];
    primaryReason = 'Available farm feed';
  }

  // Male Feed Rule: From 28 weeks till End, males eat dedicated Male Feed
  const needsMaleFeed = ageWeeks >= 28 && compatibleMale.length > 0;
  const flockSpecificMale = flockKey
    ? compatibleMale.filter((pf) => normalizeMatchKey(pf.formulation?.flockName) === flockKey)
    : [];
  const allowedMaleFeeds = flockSpecificMale.length > 0 ? flockSpecificMale : compatibleMale;

  let maleMatch = null;
  let maleReason = '';

  if (needsMaleFeed && allowedMaleFeeds.length > 0) {
    maleMatch =
      allowedMaleFeeds.find((pf) => normalizeMatchKey(pf.formulation?.flockName) === 'allflocks') ||
      allowedMaleFeeds[0];
    if (maleMatch) {
      maleReason = `Male 28w+ (${Math.floor(ageWeeks)}w)`;
    }
  }

  return {
    primaryFeedId: primaryMatch?.formulation?._id ? String(primaryMatch.formulation._id) : '',
    primaryReason,
    maleFeedId: maleMatch?.formulation?._id ? String(maleMatch.formulation._id) : '',
    maleReason,
    needsMaleFeed,
    ageWeeks,
    allowedPrimaryFeeds,
    allowedMaleFeeds,
  };
}
