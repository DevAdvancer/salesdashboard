"use client";

import { useSyncExternalStore } from "react";
import {
  DEFAULT_DISPLAY_TIME_ZONE,
  DISPLAY_TIME_ZONE_CHANGE_EVENT,
  getDisplayTimeZone,
} from "@/lib/utils/display-time-zone";

function subscribe(refresh: () => void) {
  window.addEventListener(DISPLAY_TIME_ZONE_CHANGE_EVENT, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(DISPLAY_TIME_ZONE_CHANGE_EVENT, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useDisplayTimeZone() {
  return useSyncExternalStore(subscribe, getDisplayTimeZone, () => DEFAULT_DISPLAY_TIME_ZONE);
}
