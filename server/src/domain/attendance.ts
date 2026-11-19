export interface AttendanceMetrics {
  lateMinutes: number;
  earlyLeaveMinutes: number;
  workedMinutes: number;
}

/**
 * Computes late / early-leave / worked minutes.
 * - Late counts only beyond the grace period, measured from scheduled start.
 * - Worked minutes are clamped to the scheduled window (early arrival / staying late is not paid unless OT approved).
 */
export function computeAttendanceMetrics(p: {
  checkIn: Date | null;
  checkOut: Date | null;
  scheduledStart: Date | null;
  scheduledEnd: Date | null;
  graceMinutes: number;
}): AttendanceMetrics {
  const { checkIn, checkOut, scheduledStart, scheduledEnd, graceMinutes } = p;
  let lateMinutes = 0;
  let earlyLeaveMinutes = 0;
  let workedMinutes = 0;
  if (checkIn && scheduledStart) {
    const late = Math.floor((checkIn.getTime() - scheduledStart.getTime()) / 60_000);
    lateMinutes = late > graceMinutes ? late : 0;
  }
  if (checkOut && scheduledEnd) {
    const early = Math.floor((scheduledEnd.getTime() - checkOut.getTime()) / 60_000);
    earlyLeaveMinutes = early > 0 ? early : 0;
  }
  if (checkIn && checkOut) {
    const start = scheduledStart && checkIn < scheduledStart ? scheduledStart : checkIn;
    const end = scheduledEnd && checkOut > scheduledEnd ? scheduledEnd : checkOut;
    workedMinutes = Math.max(0, Math.floor((end.getTime() - start.getTime()) / 60_000));
  }
  return { lateMinutes, earlyLeaveMinutes, workedMinutes };
}

export function geofenceStatus(distanceM: number | null, radiusM: number): boolean | null {
  if (distanceM === null) return null;
  return distanceM <= radiusM;
}
