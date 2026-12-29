const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

export function getIstYMD(offsetDays = 0) {
  const dt = new Date(Date.now() + offsetDays * 86400000);
  return IST_DATE_FMT.format(dt);
}

/**
 * Enforces date selection window:
 * - Future dates (> today IST) are blocked for ALL users including admin/developer.
 * - Non-admin/non-developer users can only select today or up to 2 days back (3 days total: e.g. 29, 28, 27).
 */
export function validateEntryDateWindow(dateInput, userRole, label = 'Date') {
  const todayYmd = getIstYMD(0);
  const minUserYmd = getIstYMD(-2);
  const cleanYmd = dateInput ? String(dateInput).slice(0, 10) : todayYmd;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanYmd)) {
    return { error: `Invalid ${label}.`, status: 400 };
  }

  const parsedDate = new Date(`${cleanYmd}T12:00:00.000Z`);
  if (Number.isNaN(parsedDate.getTime())) {
    return { error: `Invalid ${label}.`, status: 400 };
  }

  if (cleanYmd > todayYmd) {
    return { error: `${label}: Future dates are not allowed.`, status: 400 };
  }

  const isAdminOrDev = ['admin', 'developer'].includes(userRole);
  if (!isAdminOrDev && cleanYmd < minUserYmd) {
    return {
      error: `${label}: You can only select today or up to 2 days back (${minUserYmd} to ${todayYmd}).`,
      status: 400,
    };
  }

  return { ymd: cleanYmd, date: parsedDate };
}
