import type { MonthlyTarget } from "@/lib/types";

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

export function formatClosedLeads(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "closure" : "closures"}`;
}

export function formatTargetValue(value: number, metric?: MonthlyTarget["metric"]): string {
  return metric === "closures" ? formatClosedLeads(value) : currency.format(value);
}

export function monthlyTargetAssignmentGroup(target: Pick<MonthlyTarget, "$id" | "assignmentGroupId">): string {
  return target.assignmentGroupId || target.$id;
}
