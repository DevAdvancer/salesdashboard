"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/contexts/auth-context";
import { attendanceExempt, attendanceGateStartsAt, attendanceSelfMarkOpen } from '@/lib/utils/crm-access-policy';
import { easternWallTimeToIso, getCurrentEasternIsoDate } from '@/lib/utils/eastern-date';
import { useToast } from "@/components/ui/use-toast";
import { getMyAttendanceToggleStateAction, markMyselfPresentAction } from "@/app/actions/attendance/mark";
import { cacheClientRead, clearClientReadCache } from "@/lib/utils/client-read-cache";

type ToggleState = Awaited<ReturnType<typeof getMyAttendanceToggleStateAction>>;

const REFRESH_MS = 5 * 60 * 1000;
const ATTENDANCE_TOGGLE_SCOPE = "attendance:self-toggle";

/** The next moment the button can change by itself: 10 AM Eastern today, else the next Eastern midnight. */
function nextBoundaryMs(now: Date) {
  const close = Date.parse(attendanceGateStartsAt(now));
  if (close > now.getTime()) return close;
  const tomorrow = new Date(Date.parse(`${getCurrentEasternIsoDate(now)}T12:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return Date.parse(easternWallTimeToIso(`${tomorrow}T00:00`));
}

export function AttendanceSelfToggle() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [state, setState] = useState<ToggleState | null>(null);
  const [loading, setLoading] = useState(false);
  // Bumped at 10 AM Eastern and at midnight so the label follows the clock without a server call.
  const [clockTick, setClockTick] = useState(0);

  const visible = Boolean(user && !attendanceExempt(user.role, user.department));

  const refresh = useCallback(async ({ forceRefresh = false }: { forceRefresh?: boolean } = {}) => {
    if (!user || !visible) return;
    try {
      const next = await cacheClientRead(
        ATTENDANCE_TOGGLE_SCOPE,
        [user.$id],
        () =>
          getMyAttendanceToggleStateAction({
            currentUserId: user.$id,
          }),
        { ttlMs: REFRESH_MS, forceRefresh },
      );
      setState(next);
    } catch {
      setState(null);
    }
  }, [user, visible]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The server is read on load and on a new Eastern day. The open/closed window
  // is worked out from the clock; the server still checks it on click.
  const stateDateKey = state?.dateKey;
  const statePresent = state?.present === true;
  useEffect(() => {
    if (!user || !visible) return;
    const newDay = () => Boolean(stateDateKey) && getCurrentEasternIsoDate() !== stateDateKey;
    const onBoundary = () => {
      if (newDay()) void refresh({ forceRefresh: true });
      else setClockTick(tick => tick + 1);
    };
    const timer = window.setTimeout(onBoundary, Math.max(1000, nextBoundaryMs(new Date()) - Date.now() + 1000));
    // A tab left open overnight (or a sleeping laptop) catches up when it is used again.
    // Not present yet: a team lead may mark them from the Attendance page, so a
    // focus re-reads at most once per 5 minutes (shared cache). Present: no call.
    const onFocus = () => {
      if (newDay()) void refresh({ forceRefresh: true });
      else if (!statePresent) void refresh();
      setClockTick(tick => tick + 1);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh, user, visible, stateDateKey, statePresent, clockTick]);

  const view = useMemo(() => {
    const present = state?.present === true;
    const canMarkPresent = Boolean(state) && !present && attendanceSelfMarkOpen(new Date());

    if (present) {
      return {
        label: "Present",
        variant: "outline" as const,
        disabled: true,
        className: "text-green-600 border-green-600",
      };
    }

    if (canMarkPresent) {
      return {
        label: "Mark Present",
        variant: "outline" as const,
        disabled: false,
        className: "text-green-600 border-green-600",
      };
    }

    const label = "Absent";

    return {
      label,
      variant: "outline" as const,
      disabled: true,
      className: "text-red-600 border-red-600",
    };
    // clockTick re-runs this at 10 AM Eastern and on focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, clockTick]);

  if (!user || !visible) return null;

  const handleClick = async () => {
    if (!user) return;
    setLoading(true);
    try {
      await markMyselfPresentAction({ currentUserId: user.$id });
      clearClientReadCache(ATTENDANCE_TOGGLE_SCOPE);
      toast({ title: "Success", description: "Marked as present." });
      await refresh({ forceRefresh: true });
    } catch (e: unknown) {
      toast({
        title: "Error",
        description: e instanceof Error ? e.message : "Failed to mark present",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      type="button"
      size="sm"
      variant={view.variant}
      disabled={view.disabled}
      loading={loading}
      className={view.className}
      onClick={handleClick}>
      {view.label}
    </Button>
  );
}
