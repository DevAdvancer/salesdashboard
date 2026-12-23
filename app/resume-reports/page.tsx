"use client";

import { useState, useEffect } from "react";
import { ProtectedRoute } from "@/components/protected-route";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getResumeReportsAction } from "@/app/actions/resume-reports";
import { DashboardDateRange } from "@/components/dashboard/dashboard-date-range";
import { getTodayEst } from "@/lib/utils/est-date";
import { easternDayBounds } from '@/lib/utils/reporting-period';
import { PhoneCall, CheckCircle2, Clock } from "lucide-react";
import type { DateRange } from "@/lib/utils/dashboard-kpi";

export default function ResumeReportsPage() {
  const defaultDate = getTodayEst();
  const [dateRange, setDateRange] = useState<DateRange>({
    from: defaultDate,
    to: defaultDate,
  });

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<Awaited<ReturnType<typeof getResumeReportsAction>> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dateRange.from) return;
    const { from, to } = easternDayBounds(dateRange.from, dateRange.to || dateRange.from);
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.resolve().then(() => cancelled ? null : getResumeReportsAction(from, to))
      .then(result => { if (!cancelled) setData(result); })
      .catch(() => { if (!cancelled) setError('Could not load the Resume report. Please try again.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [dateRange]);

  return (
    <ProtectedRoute componentKey="resume-reports">
      <div className="space-y-6 max-w-[1400px] mx-auto pb-12">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-foreground">Resume Reports</h1>
            <p className="text-muted-foreground mt-1">
              Performance metrics and profile lifecycle timing.
            </p>
          </div>
          <DashboardDateRange
            value={dateRange}
            onChange={(r: DateRange) => {
              if (r) setDateRange(r);
            }}
          />
        </div>

        {error && (
          <div className="p-4 bg-destructive/15 text-destructive rounded-md text-sm font-medium">
            Error loading reports: {error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <Card className="shadow-sm">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Completed Calls</CardTitle>
              <PhoneCall className="h-4 w-4 text-primary" />
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="h-8 w-16 bg-muted animate-pulse rounded" />
              ) : (
                <>
                  <div className="text-3xl font-bold">{data?.completedCallsCount ?? 0}</div>
                  <p className="text-xs text-muted-foreground mt-1">Calls marked as Done</p>
                </>
              )}
            </CardContent>
          </Card>

          <Card className="shadow-sm">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Completed Profiles</CardTitle>
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="h-8 w-16 bg-muted animate-pulse rounded" />
              ) : (
                <>
                  <div className="text-3xl font-bold">{data?.completedProfilesCount ?? 0}</div>
                  <p className="text-xs text-muted-foreground mt-1">Moved to Marketing</p>
                </>
              )}
            </CardContent>
          </Card>

          <Card className="shadow-sm">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Avg Completion Time</CardTitle>
              <Clock className="h-4 w-4 text-amber-500" />
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="h-8 w-32 bg-muted animate-pulse rounded" />
              ) : (
                <>
                  <div className="text-3xl font-bold">{data?.avgTimingStr ?? "N/A"}</div>
                  <p className="text-xs text-muted-foreground mt-1">Approval to Marketing</p>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        <Card className="shadow-sm">
          <CardHeader>
            <CardTitle>Team Performance</CardTitle>
            <CardDescription>Performance metrics grouped by team member.</CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="py-12 text-center text-muted-foreground animate-pulse">Loading data...</div>
            ) : !error && data && (
              <div className="rounded-md border">
                <Table aria-label="Team Performance" className="min-w-[720px]">
                  <TableHeader>
                    <TableRow className="cursor-default bg-muted/40 hover:bg-muted/40">
                      <TableHead scope="col">Team Member</TableHead>
                      <TableHead scope="col" className="text-right">Completed Calls</TableHead>
                      <TableHead scope="col" className="text-right">From Sales Calls</TableHead>
                      <TableHead scope="col" className="text-right">From Resume Admin</TableHead>
                      <TableHead scope="col" className="text-right">Created Manually</TableHead>
                      <TableHead scope="col" className="text-right">Completed Profiles</TableHead>
                      <TableHead scope="col" className="text-right">Avg Time Taken</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.agentReports.length === 0 && (
                      <TableRow className="cursor-default hover:bg-transparent">
                        <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                          No data found for this date range.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.agentReports.map(person => (
                      <TableRow key={person.personId} className="cursor-default">
                        <TableCell className="font-medium">{person.assignedToName}</TableCell>
                        <TableCell className="text-right tabular-nums">{person.completedCallsCount}</TableCell>
                        <TableCell className="text-right tabular-nums">{person.fromCalls}</TableCell>
                        <TableCell className="text-right tabular-nums">{person.fromResumeAdmin}</TableCell>
                        <TableCell className="text-right tabular-nums">{person.created}</TableCell>
                        <TableCell className="text-right tabular-nums">{person.completedProfilesCount}</TableCell>
                        <TableCell className="text-right tabular-nums">{person.avgTimingStr}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </ProtectedRoute>
  );
}
