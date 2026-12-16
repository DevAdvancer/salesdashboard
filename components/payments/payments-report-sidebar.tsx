"use client";

import { useMemo } from "react";
import { Banknote, CheckCircle2, Clock, Wallet } from "lucide-react";
import type { PaymentsReportRow } from "@/app/actions/client-payments/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const dateFormatter = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", 
  month: "short",
  day: "2-digit",
});

export function summarizeReport(rows: PaymentsReportRow[]) {
  const statuses = { fully_paid: 0, partially_paid: 0, not_paid: 0, non_upfront: 0, refunded: 0 };
  let amountPaid = 0;
  let amountPaidCount = 0;
  let registrations = 0;
  let totalAmount = 0;
  let pendingAmount = 0;
  let mostRecent: { at: string; company: string } | null = null;
  for (const row of rows) {
    statuses[row.status]++;
    amountPaid += row.upfrontReceived;
    if (row.upfrontReceived > 0) amountPaidCount++;
    registrations += row.registrationReceived;
    totalAmount += row.leadAmount;
    // Paid already includes the registration and later collections.
    pendingAmount += Math.max(0, row.leadAmount - (row.totalPaid ?? 0));
    const at = row.lastUpdate?.createdAt ?? row.createdAt;
    if (at && (!mostRecent || new Date(at) > new Date(mostRecent.at))) {
      mostRecent = { at, company: row.company || "Unknown" };
    }
  }
  return { statuses, amountPaid, amountPaidCount, registrations, totalAmount, pendingAmount, mostRecent, count: rows.length };
}

export function PaymentsReportSidebar({ stats }: { stats: ReturnType<typeof summarizeReport> }) {
  const breakdown = useMemo(() => {
    const total = Math.max(stats.count, 1);
    return [
      { key: "fully_paid", label: "Fully Paid", value: stats.statuses.fully_paid, tone: "bg-emerald-500" },
      { key: "partially_paid", label: "Partially Paid", value: stats.statuses.partially_paid, tone: "bg-amber-500" },
      { key: "not_paid", label: "Not Paid", value: stats.statuses.not_paid, tone: "bg-zinc-400" },
      { key: "non_upfront", label: "Non-Upfront", value: stats.statuses.non_upfront, tone: "bg-sky-500" },
      { key: "refunded", label: "Refunded", value: stats.statuses.refunded, tone: "bg-rose-500" },
    ].map(item => ({ ...item, pct: Math.round((item.value / total) * 100) }));
  }, [stats]);

  return (
    <aside
      aria-label="Payments report sidebar"
      className="space-y-4 lg:sticky lg:top-6 lg:self-start"
    >
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Wallet className="h-4 w-4" />
            Summary
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <SidebarStat
            icon={<Banknote className="h-4 w-4" />}
            label="Total Amount"
            value={currency.format(stats.totalAmount)}
            sub="Sum of all lead totals"
          />
          <SidebarStat
            icon={<CheckCircle2 className="h-4 w-4" />}
            label="Upfront (collected)"
            value={currency.format(stats.amountPaid)}
            sub={`${stats.amountPaidCount} of ${stats.count} record${
              stats.count === 1 ? "" : "s"
            }`}
          />
          <SidebarStat
            icon={<CheckCircle2 className="h-4 w-4" />}
            label="Registrations"
            value={currency.format(stats.registrations)}
            sub="Excluded from revenue"
          />
          <SidebarStat
            icon={<Clock className="h-4 w-4" />}
            label="Most recent activity"
            value={
              stats.mostRecent
                ? dateFormatter.format(new Date(stats.mostRecent.at))
                : "—"
            }
            sub={stats.mostRecent?.company ?? "No activity yet"}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Status mix</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {breakdown.map((b) => (
            <div key={b.key} className="space-y-1">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">{b.label}</span>
                <span className="text-muted-foreground">
                  {b.value} · {b.pct}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={b.pct}
                aria-label={`${b.label} percentage`}
                className="h-2 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className={`h-full ${b.tone}`}
                  style={{ width: `${b.pct}%` }}
                />
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </aside>
  );
}

function SidebarStat({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          {label}
        </p>
        <p className="truncate text-sm font-semibold">{value}</p>
        <p className="truncate text-xs text-muted-foreground">{sub}</p>
      </div>
    </div>
  );
}
