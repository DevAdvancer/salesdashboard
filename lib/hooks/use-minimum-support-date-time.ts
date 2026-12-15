import { useEffect, useState } from "react";

import { getMinimumSupportDateTime, supportWallTime } from "@/lib/utils/support-schedule";

export function useMinimumSupportDateTime(active: boolean, timeZone: string) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!active) return;

    const refresh = () => setNow(new Date());
    refresh();
    const interval = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(interval);
  }, [active]);

  return {
    minimum: getMinimumSupportDateTime(now, timeZone),
    today: supportWallTime(now, timeZone).slice(0, 10),
    now,
  };
}
