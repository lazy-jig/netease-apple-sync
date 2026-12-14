/**
 * Daily auto-sync scheduler with configurable time, missed-run catch-up, and retry backoff.
 */

export const MAX_RETRY_ATTEMPTS = 3;
export const RETRY_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000];

export function normalizeScheduleConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : true;
  const hour = Number.isInteger(Number(input.hour)) ? Math.max(0, Math.min(23, Number(input.hour))) : 6;
  const minute = Number.isInteger(Number(input.minute)) ? Math.max(0, Math.min(59, Number(input.minute))) : 30;
  const catchUpOnStart = typeof input.catchUpOnStart === 'boolean' ? input.catchUpOnStart : true;
  const retentionMode = ['archive_daily', 'keep_7_days', 'keep_today', 'keep_all'].includes(input.retentionMode)
    ? input.retentionMode
    : 'archive_daily';
  return { enabled, hour, minute, catchUpOnStart, retentionMode };
}

export function getZonedParts(date = new Date(), timeZone = process.env.TZ || 'Asia/Shanghai') {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/**
 * Compute the next scheduled execution timestamp as an ISO string.
 */
export function computeNextRunAt(now, schedule, lastScheduledDate = '', timeZone = process.env.TZ || 'Asia/Shanghai') {
  const cfg = normalizeScheduleConfig(schedule);
  if (!cfg.enabled) return null;
  const cur = getZonedParts(now, timeZone);
  const nowMinutes = cur.hour * 60 + cur.minute;
  const targetMinutes = cfg.hour * 60 + cfg.minute;

  // Determine whether today's slot is still ahead (or missed & catchUp enabled)
  const ranToday = lastScheduledDate === cur.dateStr;
  let dayOffset = 0;
  if (ranToday || nowMinutes >= targetMinutes) {
    dayOffset = 1;
  }

  // Construct target local time accurately using UTC anchor + timezone offset probe
  const probeUtc = new Date(Date.UTC(cur.year, cur.month - 1, cur.day + dayOffset, cfg.hour, cfg.minute, 0));
  const probeLocal = getZonedParts(probeUtc, timeZone);
  const offsetMinutes =
    (Date.UTC(probeLocal.year, probeLocal.month - 1, probeLocal.day, probeLocal.hour, probeLocal.minute) -
      probeUtc.getTime()) /
    60000;
  return new Date(probeUtc.getTime() - offsetMinutes * 60000).toISOString();
}

/**
 * Decide whether the scheduler should trigger a run right now.
 * Returns `{ shouldRun, reason, dateStr }`.
 */
export function evaluateScheduleTick({
  now = new Date(),
  schedule,
  lastScheduledDate = '',
  retryState = null,
  isStartup = false,
  timeZone = process.env.TZ || 'Asia/Shanghai',
}) {
  const cfg = normalizeScheduleConfig(schedule);
  const cur = getZonedParts(now, timeZone);

  if (!cfg.enabled) {
    return { shouldRun: false, reason: null, dateStr: cur.dateStr };
  }

  // 1. Pending automatic retry for today's failed run
  if (
    retryState &&
    retryState.date === cur.dateStr &&
    retryState.attempt > 0 &&
    retryState.attempt <= MAX_RETRY_ATTEMPTS &&
    Date.parse(retryState.nextAt) <= now.getTime()
  ) {
    return { shouldRun: true, reason: `retry-${retryState.attempt}`, dateStr: cur.dateStr };
  }

  // 2. Normal daily schedule check (and startup catch-up if past scheduled time today)
  const nowMinutes = cur.hour * 60 + cur.minute;
  const targetMinutes = cfg.hour * 60 + cfg.minute;
  if (lastScheduledDate !== cur.dateStr && nowMinutes >= targetMinutes) {
    if (isStartup && !cfg.catchUpOnStart) {
      return { shouldRun: false, reason: null, dateStr: cur.dateStr };
    }
    return {
      shouldRun: true,
      reason: isStartup ? 'startup-catchup' : 'scheduled',
      dateStr: cur.dateStr,
    };
  }

  return { shouldRun: false, reason: null, dateStr: cur.dateStr };
}

export function nextRetryState(dateStr, previousRetry = null, now = new Date()) {
  const prevAttempt = previousRetry?.date === dateStr ? Number(previousRetry.attempt) || 0 : 0;
  const nextAttempt = prevAttempt + 1;
  if (nextAttempt > MAX_RETRY_ATTEMPTS) return null;
  const delayMs = RETRY_BACKOFF_MS[nextAttempt - 1] ?? RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1];
  return {
    date: dateStr,
    attempt: nextAttempt,
    maxAttempts: MAX_RETRY_ATTEMPTS,
    nextAt: new Date(now.getTime() + delayMs).toISOString(),
  };
}
