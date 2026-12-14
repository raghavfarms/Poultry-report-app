/**
 * Salary & Penalty Calculation Service
 * Pure mathematical formulas for worker monthly payroll.
 */

export const AUTO_LATE_CUTOFF_MINUTES = 11 * 60; // 11:00 AM IST

/**
 * Morning Auto-Late applies only when check-in is after the deadline (e.g. 08:15 AM)
 * and at or before 11:00 AM. Mid-day / afternoon / half-day check-ins after 11:00 AM
 * are not penalized as morning late.
 */
export function isAutoLateCheckIn(checkInMins, effectiveDeadlineMins) {
  return (
    checkInMins !== null &&
    checkInMins > effectiveDeadlineMins &&
    checkInMins <= AUTO_LATE_CUTOFF_MINUTES
  );
}

/**
 * Resolve the salary slab for a worker's category.
 */
export function resolveCategoryScale(category, fixedScale) {
  if (category === 'SUPERVISOR') return fixedScale.aiSupervisor;
  if (category === 'FEMALE_WORKER') return fixedScale.femaleWorker;
  return fixedScale.maleWorker;
}

/**
 * Determine monthly Base Salary slab:
 * - 0 if presentDays <= 0
 * - fullSalary when dutyDays >= dutyDayThreshold (default 25)
 * - belowThresholdSalary otherwise
 */
export function calculateBaseSalary({ presentDays, dutyDays, fixedScale, category }) {
  if (presentDays <= 0) return 0;
  const catScale = resolveCategoryScale(category, fixedScale);
  return dutyDays >= fixedScale.dutyDayThreshold
    ? catScale.fullSalary
    : catScale.belowThresholdSalary;
}

/**
 * One-day salary = Base Salary / Days in Month.
 */
export function calculateOneDaySalary(baseSalary, daysInMonth) {
  return baseSalary > 0 && daysInMonth > 0 ? baseSalary / daysInMonth : 0;
}

/**
 * Compute all salary, penalty, effective duty, and pro-rata net salary fields for a worker:
 * - effectiveDutyDays = max(0, presentDays - penaltyDays)
 * - penaltyDaysDeduction = round(oneDaySalary * penaltyDays)
 * - totalDeduction = penaltyAmount + penaltyDaysDeduction
 * - netSalary = presentDays <= 0 ? 0 : max(0, round(effectiveDutyDays * oneDaySalary) - penaltyAmount)
 */
export function calculateWorkerSalarySummary({
  presentDays,
  daysInMonth,
  category,
  fixedScale,
  penalties = [],
  autoLateIncidents = [],
}) {
  const dutyDays = presentDays;
  const baseSalary = calculateBaseSalary({ presentDays, dutyDays, fixedScale, category });
  const oneDaySalary = calculateOneDaySalary(baseSalary, daysInMonth);

  const penaltyDays = penalties.reduce((acc, p) => acc + (Number(p.penaltyDays) || 0), 0);
  const effectiveDutyDays = Math.max(0, presentDays - penaltyDays);

  const manualPenaltyAmount = penalties.reduce((acc, p) => acc + (Number(p.penaltyAmount) || 0), 0);
  const autoLateAmount = autoLateIncidents.reduce(
    (acc, p) => acc + (Number(p.penaltyAmount) || 0),
    0
  );
  const penaltyAmount = manualPenaltyAmount + autoLateAmount;

  const penaltyDaysDeduction =
    penaltyDays > 0 && oneDaySalary > 0 ? Math.round(oneDaySalary * penaltyDays) : 0;
  const totalDeduction = penaltyAmount + penaltyDaysDeduction;

  const earnedBeforeLate = Math.round(effectiveDutyDays * oneDaySalary);
  const netSalary = presentDays <= 0 ? 0 : Math.max(0, earnedBeforeLate - penaltyAmount);

  return {
    dutyDays,
    baseSalary,
    oneDaySalary,
    penaltyDays,
    effectiveDutyDays,
    penaltyAmount,
    penaltyDaysDeduction,
    totalDeduction,
    netSalary,
  };
}
