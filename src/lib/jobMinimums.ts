// ── AB5: driver-set job minimums ─────────────────────────────────────────────
// Each independent driver chooses which jobs they see, based on their own pay
// minimums. Keeping a record of the values a driver chose (with dates) shows
// that drivers set their own terms. Settings live on the driver profile
// (PATCH /api/drivers/:id/profile → preferences.minPayoutPerJob /
// preferences.maxTripDistanceMiles) and are mirrored in localStorage for
// instant, offline-safe access in the gig board.

export const SUGGESTED_MIN_PAYOUT = 30;

export interface JobMinimums {
  minPayoutPerJob: number | null; // null = show every job
  maxTripDistanceMiles: number | null; // null = any distance
}

export interface JobMinimumsChange {
  changedAt: string; // ISO timestamp
  minPayoutPerJob: number | null;
  maxTripDistanceMiles: number | null;
}

const LS_MIN_PAYOUT = 'driverMinPayoutPerJob';
const LS_MAX_DISTANCE = 'driverMaxTripDistanceMiles';
const LS_HISTORY = 'driverJobMinimumsHistory';

function readNumber(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

export function getJobMinimums(): JobMinimums {
  return {
    minPayoutPerJob: readNumber(LS_MIN_PAYOUT),
    maxTripDistanceMiles: readNumber(LS_MAX_DISTANCE),
  };
}

export function getMinimumsHistory(): JobMinimumsChange[] {
  try {
    const raw = localStorage.getItem(LS_HISTORY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(-50) : [];
  } catch {
    return [];
  }
}

/** Write values to localStorage without touching the change history. */
export function writeJobMinimums(mins: JobMinimums): void {
  try {
    localStorage.setItem(
      LS_MIN_PAYOUT,
      mins.minPayoutPerJob == null ? '' : String(mins.minPayoutPerJob),
    );
    localStorage.setItem(
      LS_MAX_DISTANCE,
      mins.maxTripDistanceMiles == null ? '' : String(mins.maxTripDistanceMiles),
    );
  } catch {
    // storage unavailable — settings just won't persist locally
  }
}

/**
 * Save new minimums locally and append a change-history entry (date + value).
 * Returns the updated history so the caller can also persist it on the server
 * (preferences.jobMinimumsHistory) as the AB5 record.
 */
export function setJobMinimums(mins: JobMinimums): JobMinimumsChange[] {
  writeJobMinimums(mins);
  const history = getMinimumsHistory();
  history.push({
    changedAt: new Date().toISOString(),
    minPayoutPerJob: mins.minPayoutPerJob,
    maxTripDistanceMiles: mins.maxTripDistanceMiles,
  });
  const trimmed = history.slice(-50);
  try {
    localStorage.setItem(LS_HISTORY, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
  return trimmed;
}

export type JobMinimumsResult = 'visible' | 'below-payout' | 'over-distance';

/** Check one job against the driver's own minimums. */
export function evaluateJobAgainstMinimums(
  payout: number | null | undefined,
  miles: number | null | undefined,
  mins: JobMinimums,
): JobMinimumsResult {
  if (
    mins.minPayoutPerJob != null &&
    (payout == null || payout < mins.minPayoutPerJob)
  ) {
    return 'below-payout';
  }
  if (
    mins.maxTripDistanceMiles != null &&
    (miles == null || miles > mins.maxTripDistanceMiles)
  ) {
    return 'over-distance';
  }
  return 'visible';
}
