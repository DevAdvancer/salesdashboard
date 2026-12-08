"use client";

import { useEffect, useMemo, useState } from "react";
import { DateRangePicker } from '@/components/ui/date-picker';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { getWeeklyReport } from "@/lib/services/weekly-report-service";
import { expandIsoDateToEnd, expandIsoDateToStart } from "@/lib/utils/iso-date-range";
import type { WeeklyReportResult } from "@/app/actions/weekly-report";
import type { User } from "@/lib/types";
import { getCurrentWeekEst } from "@/lib/utils/est-date";

type Kpi = WeeklyReportResult["teams"][number]["totals"]["kpi"];

/**
 * Inline KPI summary used in the report table — shows met / total day
 * count and a tooltip with the per-day breakdown.
 */
function KpiBadge({ kpi }: { kpi: Kpi }) {
  const ratio = `${kpi.daysMet}/${kpi.totalDays}`;
  const title =
    kpi.daily.length === 0
      ? "KPI: no days in range"
      : kpi.daily
          .map((d) => `${d.date}: ${d.done ? "✓" : "—"}`)
          .join("\n");

  const variant = kpi.daysMet === kpi.totalDays
    ? "active"
    : kpi.daysMet === 0
      ? "inactive"
      : "default";

  return (
    <div className="flex flex-col items-start gap-1">
      <Badge variant={variant} title={title}>
        KPI {ratio}
      </Badge>
      <div className="flex flex-wrap gap-0.5" aria-label="per-day KPI">
        {kpi.daily.map((day) => (
          <span
            key={day.date}
            title={`${day.date}: ${day.done ? "Met (1+ lead)" : "Missed (0 leads)"}`}
            className={
              day.done
                ? "h-2 w-2 rounded-sm bg-emerald-500"
                : "h-2 w-2 rounded-sm bg-amber-400"
            }
          />
        ))}
      </div>
    </div>
  );
}

export function WeeklyReportDashboard({ user }: { user: User }) {
  const [range, setRange] = useState<{ from?: string; to?: string }>(() => getCurrentWeekEst());
  const [report, setReport] = useState<WeeklyReportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isoRange = useMemo(() => {
    if (!range.from || !range.to) return null;
    return {
      from: expandIsoDateToStart(range.from),
      to: expandIsoDateToEnd(range.to),
    };
  }, [range.from, range.to]);

  useEffect(() => {
    async function load() {
      if (!isoRange) return;
      try {
        setLoading(true);
        setError(null);
        const result = await getWeeklyReport(user.$id, isoRange.from, isoRange.to);
        setReport(result);
      } catch (err) {
        console.error("Failed to load weekly report:", err);
        setReport(null);
        setError("Weekly report is not available for your current permissions.");
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, [isoRange, user.$id]);

  const singleMember = report?.teams.length === 1 && report.teams[0]?.members.length === 1 ? report.teams[0] : null;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="space-y-2">
          <CardTitle>Weekly Report</CardTitle>
          <div className="max-w-md">
            <DateRangePicker value={range} onChange={setRange} />
          </div>
          <p className="text-xs text-muted-foreground">Defaults to the current week, Monday–Sunday (Eastern).</p>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            LinkedIn leads include leads later marked Not Interested and use the lead creation date.
            Not Interested uses the marking date and the previous agent, in Eastern time.
            Follow-ups count saves that schedule, reschedule, or complete a follow-up during the selected dates.
          </p>
        </CardContent>
      </Card>

      {error && (
        <Card className="border-destructive">
          <CardContent className="pt-5">
            <p className="text-sm text-muted-foreground">{error}</p>
          </CardContent>
        </Card>
      )}

      {loading && (
        <Card>
          <CardContent className="p-6">
            <p className="text-sm text-muted-foreground">Loading report…</p>
          </CardContent>
        </Card>
      )}

      {!loading && report && singleMember && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">KPI</CardTitle>
            </CardHeader>
            <CardContent>
              <KpiBadge kpi={singleMember.totals.kpi} />
            </CardContent>
          </Card>
          {[
            ["Calls", singleMember.totals.calls],
            ["Follow-ups", singleMember.totals.followups],
            ["Leads", singleMember.totals.leads],
            ["LinkedIn Leads", singleMember.totals.linkedinLeads],
            ["Closures", singleMember.totals.closures],
            ["Cold Calls", singleMember.totals.coldCalls],
            ["Not Interested", singleMember.totals.notInterested],
            ["LinkedIn Not Interested", singleMember.totals.linkedinNotInterested],
          ].map(([label, value]) => (
            <Card key={label}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-semibold">{value as any}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {!loading &&
        report &&
        !singleMember &&
        report.teams.map((team, idx) => {
          if (!team.teamLead) {
            return (
              <Card key={`unassigned-${idx}`}>
                <CardHeader>
                  <CardTitle>Team: Unassigned</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-lg">Not Interested:</span>
                    <span className="text-lg">{team.totals.notInterested}</span>
                  </div>
                </CardContent>
              </Card>
            );
          }
          return (
          <Card key={`${team.teamLead.$id}-${idx}`}>
            <CardHeader>
              <CardTitle>
                Team: {team.teamLead.name}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow className="cursor-default hover:bg-transparent">
                    <TableHead>User</TableHead>
                    <TableHead>Calls</TableHead>
                    <TableHead>Follow-ups</TableHead>
                    <TableHead>Leads</TableHead>
                    <TableHead>LinkedIn Leads</TableHead>
                    <TableHead>Closures</TableHead>
                    <TableHead>Cold Calls</TableHead>
                    <TableHead>Not Interested</TableHead>
                    <TableHead>LinkedIn Not Interested</TableHead>
                    <TableHead>KPI</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {team.members.map((member) => (
                    <TableRow key={member.user.$id} className="cursor-default">
                      <TableCell className="font-medium">{member.user.name}</TableCell>
                      <TableCell>{member.metrics.calls}</TableCell>
                      <TableCell>{member.metrics.followups}</TableCell>
                      <TableCell>{member.metrics.leads}</TableCell>
                      <TableCell>{member.metrics.linkedinLeads}</TableCell>
                      <TableCell>{member.metrics.closures}</TableCell>
                      <TableCell>{member.metrics.coldCalls}</TableCell>
                      <TableCell>{member.metrics.notInterested}</TableCell>
                      <TableCell>{member.metrics.linkedinNotInterested}</TableCell>
                      <TableCell><KpiBadge kpi={member.metrics.kpi} /></TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="cursor-default bg-[var(--surface-1)] hover:bg-[var(--surface-1)]">
                    <TableCell className="font-semibold">Total</TableCell>
                    <TableCell className="font-semibold">{team.totals.calls}</TableCell>
                    <TableCell className="font-semibold">{team.totals.followups}</TableCell>
                    <TableCell className="font-semibold">{team.totals.leads}</TableCell>
                    <TableCell className="font-semibold">{team.totals.linkedinLeads}</TableCell>
                    <TableCell className="font-semibold">{team.totals.closures}</TableCell>
                    <TableCell className="font-semibold">{team.totals.coldCalls}</TableCell>
                    <TableCell className="font-semibold">{team.totals.notInterested}</TableCell>
                    <TableCell className="font-semibold">{team.totals.linkedinNotInterested}</TableCell>
                    <TableCell><KpiBadge kpi={team.totals.kpi} /></TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          );
        })}
    </div>
  );
}
