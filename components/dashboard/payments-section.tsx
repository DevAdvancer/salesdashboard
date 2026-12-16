"use client";

import { CrmSelect } from '@/components/ui/crm-select';
import { dashboardBranchRevenue, summarizePayments, normalizeCompanyKey, KNOWN_COMPANIES } from '@/lib/utils/dashboard-branch-revenue';

import { getCurrentEasternIsoDate } from '@/lib/utils/eastern-date';

import { useMemo, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { PaymentInsightRecord } from "@/app/actions/client-payments/shared";
import type { PaymentStatus, Branch } from "@/lib/types";

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const STATUS_FILTERS: { value: "all" | PaymentStatus; label: string }[] = [
  { value: "all", label: "All" },
  { value: "fully_paid", label: "Fully paid" },
  { value: "partially_paid", label: "Partially paid" },
  { value: "not_paid", label: "Not paid" },
  { value: "refunded", label: "Refunded" },
];

type KnownCompany = (typeof KNOWN_COMPANIES)[number];

type CompanyFilter = "all" | KnownCompany;

function matchesCompany(recordCompany: string, filter: CompanyFilter): boolean {
  if (filter === "all") return true;
  return (
    normalizeCompanyKey(recordCompany ?? "") === normalizeCompanyKey(filter)
  );
}

interface PaymentsSectionProps {
  records: PaymentInsightRecord[];
  isLoading: boolean;
  rangeLabel?: string;
  dateFilter?: {
    from?: string;
    to?: string;
  };
  /** Total from assessment + interview technical payments for the selected period. */
  technicalPayments?: { amount: number; branchId: string | null; company?: string }[];
  branches?: Branch[];
}

function toComparableIsoDate(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Handle YYYY-MM-DD date-only strings
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  // Handle ISO timestamps — extract the date portion
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return getCurrentEasternIsoDate(parsed);
}

function statusVariant(status: PaymentStatus) {
  if (status === "fully_paid") return "active" as const;
  if (status === "partially_paid") return "default" as const;
  return "inactive" as const;
}

export function PaymentsSection({
  records,
  isLoading,
  rangeLabel,
  dateFilter,
  technicalPayments = [],
  branches = [],
}: PaymentsSectionProps) {
  const [statusFilter, setStatusFilter] = useState<"all" | PaymentStatus>(
    "all",
  );
  const [companyFilter, setCompanyFilter] = useState<CompanyFilter>("all");

  const companyTechnicalPayments = useMemo(() => technicalPayments.filter(payment => matchesCompany(payment.company || '', companyFilter)), [technicalPayments, companyFilter]);
  const technicalPaymentsTotal = companyTechnicalPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  // Filter records by company first, then status.
  const companyFiltered = useMemo(
    () => records.filter((r) => matchesCompany(r.company, companyFilter)),
    [records, companyFilter],
  );

  const filteredRecords = useMemo(() => {
    let recordsToFilter = companyFiltered;

    // Apply date range filter if provided
    if (dateFilter?.from || dateFilter?.to) {
      recordsToFilter = recordsToFilter.filter((r) => {
        const recordDate = r.isReceiptOnly ? r.receiptDate : r.isFollowupOnly ? r.followupsPayments?.[0]?.date || toComparableIsoDate(r.createdAt)
          : toComparableIsoDate(r.closedAt) || toComparableIsoDate(r.createdAt);
        if (dateFilter.from) {
          if (recordDate && recordDate < dateFilter.from) return false;
        }
        if (dateFilter.to) {
          if (recordDate && recordDate > dateFilter.to) return false;
        }
        return true;
      });
    }

    if (statusFilter === "all") return recordsToFilter;
    return recordsToFilter.filter((r) => r.status === statusFilter);
  }, [companyFiltered, statusFilter, dateFilter]);
  const branchRevenue = useMemo(() => dashboardBranchRevenue(filteredRecords, companyTechnicalPayments, branches.map(branch => branch.$id)),
    [filteredRecords, companyTechnicalPayments, branches]);

  const { displayRows, grandTotals } = useMemo(() => summarizePayments(filteredRecords), [filteredRecords]);

  return (
    <Card id="tour-payments-section">
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base sm:text-lg">Payments</CardTitle>
            <CardDescription>
              {rangeLabel
                ? `${rangeLabel} — by company`
                : "All-time by company + per-month received"}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Company dropdown */}
            <CrmSelect
              value={companyFilter}
              onChange={(e) =>
                setCompanyFilter(e.target.value as CompanyFilter)
              }
              className="h-8 rounded-full border border-[var(--hairline)] bg-[var(--soft-cloud)] pl-3 pr-8 pr-7 text-xs font-medium leading-none transition-colors hover:border-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--ink)]/20"
              aria-label="Filter by company">
              <option value="all">All companies</option>
              {KNOWN_COMPANIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </CrmSelect>
            {/* Status filter chips */}
            <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--hairline)] bg-[var(--soft-cloud)] p-1">
              {STATUS_FILTERS.map((filter) => {
                const active = statusFilter === filter.value;
                return (
                  <button
                    key={filter.value}
                    type="button"
                    onClick={() => setStatusFilter(filter.value)}
                    className={cn(
                      "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                      active
                        ? "bg-[var(--ink)] text-[var(--canvas)]"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    aria-pressed={active}>
                    {filter.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* All-time by-company table */}
        <div>
          <h4 className="mb-3 text-sm font-semibold">{rangeLabel ? "By company" : "All-time by company"}</h4>
          {isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          ) : displayRows.length === 0 ? (
            <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-[var(--hairline)] text-sm text-[var(--mute)]">
              No payment records match this filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--hairline)] text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-4 font-medium">Company</th>
                    <th className="py-2 px-4 font-medium text-right">
                      Records
                    </th>
                    <th className="py-2 px-4 font-medium text-right">Contract value</th>
                    <th className="py-2 px-4 font-medium text-right">Registrations</th>
                    <th className="py-2 px-4 font-medium text-right">
                      Upfront
                    </th>
                    <th className="py-2 px-4 font-medium text-right">
                      Follow-ups, BGC &amp; Other
                    </th>
                    <th className="py-2 pl-4 font-medium text-right">
                      Remaining
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {displayRows.map((row) => (
                    <tr
                      key={row.company}
                      className={`border-b border-[var(--hairline-soft)] last:border-0 ${row.company === "Technical payments" ? "italic text-muted-foreground" : ""}`}>
                      <td className="py-2 pr-4 font-medium">{row.company}</td>
                      <td className="py-2 px-4 text-right tabular-nums">
                        {row.count}
                      </td>
                      <td className="py-2 px-4 text-right tabular-nums">
                        {currencyFormatter.format(row.total)}
                      </td>
                      <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap text-violet-600 dark:text-violet-300">
                        {currencyFormatter.format(row.registrations)}
                      </td>
                      <td className="py-2 px-4 text-right tabular-nums">
                        {currencyFormatter.format(row.upfront)}
                      </td>
                      <td className="py-2 px-4 text-right tabular-nums text-blue-700">
                        {currencyFormatter.format(row.pending)}
                      </td>
                      <td className="py-2 pl-4 text-right tabular-nums text-amber-700">
                        {currencyFormatter.format(row.remaining)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-[var(--hairline)] font-semibold">
                    <td className="py-2 pr-4">Grand total</td>
                    <td className="py-2 px-4 text-right tabular-nums">
                      {grandTotals.count}
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums">
                      {currencyFormatter.format(grandTotals.total)}
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap text-violet-600 dark:text-violet-300">
                      {currencyFormatter.format(grandTotals.registrations)}
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums">
                      {currencyFormatter.format(grandTotals.upfront)}
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums text-blue-700">
                      {currencyFormatter.format(grandTotals.pending)}
                    </td>
                    <td className="py-2 pl-4 text-right tabular-nums text-amber-700">
                      {currencyFormatter.format(grandTotals.remaining)}
                    </td>
                  </tr>
                  <tr className="border-t border-[var(--hairline-soft)] font-semibold text-blue-700">
                    <td colSpan={4} className="py-2 pr-4">
                      Technical paid (Assessments & Interviews)
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums">
                      {currencyFormatter.format(technicalPaymentsTotal)}
                    </td>
                    <td colSpan={2}></td>
                  </tr>
                  <tr className="border-t-2 border-[var(--hairline)] font-bold text-emerald-700">
                    <td colSpan={4} className="py-2 pr-4">
                      Total Revenue (excluding registrations)
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums">
                      {currencyFormatter.format(
                        grandTotals.upfront + technicalPaymentsTotal,
                      )}
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums">
                      {currencyFormatter.format(grandTotals.pending)}
                    </td>
                    <td className="py-2 pl-4 text-right tabular-nums">
                      {currencyFormatter.format(
                        grandTotals.upfront +
                          grandTotals.pending +
                          technicalPaymentsTotal,
                      )}
                    </td>
                  </tr>
                  {branches && branches.map(b => (

                    <tr key={b.$id} className="border-t border-[var(--hairline-soft)] text-emerald-800 text-sm font-semibold">

                      <td colSpan={4} className="py-2 pr-4 text-right">

                        {b.name} Split:

                      </td>

                      <td colSpan={3} className="py-2 pl-4 text-right tabular-nums">

                        {currencyFormatter.format(branchRevenue.totals[b.$id] || 0)}

                      </td>

                    </tr>

                  ))}
                  {branchRevenue.unassigned !== 0 && <tr className="border-t border-[var(--hairline-soft)] text-sm font-semibold text-amber-700">
                    <td colSpan={4} className="py-2 pr-4 text-right">Unassigned branch:</td>
                    <td colSpan={3} className="py-2 pl-4 text-right tabular-nums">{currencyFormatter.format(branchRevenue.unassigned)}</td>
                  </tr>}

                </tfoot>
              </table>
            </div>
          )}
        </div>

        {/* Status mix badges */}
        {!isLoading && records.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Status mix:</span>
            {(
              ["fully_paid", "partially_paid", "not_paid"] as PaymentStatus[]
            ).map((status) => {
              const count = records.filter((r) => r.status === status).length;
              return (
                <Badge key={status} variant={statusVariant(status)}>
                  {status.replace("_", " ")}: {count}
                </Badge>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
