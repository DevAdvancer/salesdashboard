import type { Lead } from "@/lib/types";
import { normalizeLeadStatus } from "@/lib/utils/lead-status-workflow";

export function isClientExcludedStatus(value: unknown): boolean {
  const normalized = normalizeLeadStatus(value);
  return (
    normalized === "backout" ||
    normalized === "backedout" ||
    normalized === "notinterested"
  );
}

export function isVisibleClientLead(
  lead: Pick<Lead, "isClosed" | "status">,
): boolean {
  return lead.isClosed === true && !isClientExcludedStatus(lead.status);
}

/** Both detail pages must agree on a single destination for each record. */
export function leadDetailRedirect(
  current: "leads" | "client",
  lead: Pick<Lead, "$id" | "isClosed" | "status">,
): string | null {
  const destination = isVisibleClientLead(lead) ? "client" : "leads";
  return destination === current ? null : `/${destination}/${encodeURIComponent(lead.$id)}`;
}
