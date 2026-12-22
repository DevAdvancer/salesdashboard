"use client";

import { DashboardGreeting } from "@/components/crm-theme";
import { useAuth } from "@/lib/contexts/auth-context";
import { useRouter } from "next/navigation";
import { useEffect, useState, useMemo } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ProtectedRoute } from "@/components/protected-route";
import { Button } from "@/components/ui/button";
import { DashboardDateRange } from "@/components/dashboard/dashboard-date-range";
import { AttendanceSelfToggle } from '@/components/attendance-self-toggle';
import { NotificationBell } from "@/components/notification-bell";
import { useCurrentMonthBounds } from '@/lib/hooks/use-current-month-bounds';
import { reportingPeriodThroughToday } from '@/lib/utils/reporting-period';
import type { DateRange } from "@/lib/utils/dashboard-kpi";
import { getResumeDashboardDataAction, type ResumeDashboardData } from "@/app/actions/resume-dashboard";
import { ResumeTopMetrics } from "@/components/resume-dashboard/resume-top-metrics";
import { ResumeKpiTable } from "@/components/resume-dashboard/resume-kpi-table";
import { ResumeIntakeChart } from '@/components/resume-dashboard/resume-intake-chart';
import { ResumeCharts } from "@/components/resume-dashboard/resume-charts";
import { ResumeRecentActivity } from "@/components/resume-dashboard/resume-recent-activity";

function ResumeDashboardContent() {
  const { user, isAdmin, isMonitor, isOperations, activeDashboard } = useAuth();
  const router = useRouter();
  const reportingPeriod = useCurrentMonthBounds();
  const [customRange, setCustomRange] = useState<DateRange | null>(null);

  // Guard
  const canBeOnResumeView = isAdmin || isMonitor || isOperations || activeDashboard === "resume";

  // State
  const [rangeMode, setRangeMode] = useState(() => typeof window !== 'undefined' && window.localStorage.getItem('resume_dashboard_date_filter') === 'month' ? 'month' : 'today');
  const dateRange = useMemo(() => customRange || (rangeMode === 'month' ? reportingPeriodThroughToday(reportingPeriod, reportingPeriod.today) : { from: reportingPeriod.today, to: reportingPeriod.today }), [customRange, rangeMode, reportingPeriod.leadsFromIso, reportingPeriod.leadsToIso, reportingPeriod.today]);
  const [dashboardData, setDashboardData] = useState<ResumeDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const handleDateRangeChange = (newRange: DateRange) => {
    const month = reportingPeriodThroughToday(reportingPeriod, reportingPeriod.today);
    const mode = newRange.from === month.from && newRange.to === month.to ? 'month' : newRange.from === reportingPeriod.today && newRange.to === reportingPeriod.today ? 'today' : 'custom';
    setRangeMode(mode);
    setCustomRange(mode === 'custom' ? newRange : null);
    if (newRange.from && newRange.to && newRange.from === newRange.to) {
      localStorage.setItem('resume_dashboard_date_filter', 'today');
    } else {
      localStorage.setItem('resume_dashboard_date_filter', 'month');
    }
  };

  useEffect(() => {
    if (user?.$id && canBeOnResumeView && !reportingPeriod.isLoading && dateRange) {
      let cancelled = false;
      setFailed(false);
      setLoading(true);
      
      Promise.resolve().then(() => cancelled ? null : getResumeDashboardDataAction(dateRange))
        .then(data => {
          if (!cancelled) {
            setDashboardData(data);
            setLoading(false);
          }
        })
        .catch(err => {
          console.error("Failed to load resume dashboard data", err);
          if (!cancelled) { setFailed(true); setLoading(false); }
        });

      return () => {
        cancelled = true;
      };
    }
  }, [user?.$id, user?.role, canBeOnResumeView, dateRange, reportingPeriod.isLoading, attempt]);

  if (user && !canBeOnResumeView) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Access denied</CardTitle>
          <CardDescription>
            You don&apos;t have access to this dashboard. Returning you to the sales dashboard...
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={() => router.replace("/dashboard")}>
            Go to Sales Dashboard
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!user) return null;

  return (
    <div className="space-y-6">
      <div className="dashboard-heading flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Resume Dashboard</h1>
          <DashboardGreeting name={user.name} />
        </div>
        <div aria-hidden="true" className="holiday-garland" />
        
        <div className="flex flex-wrap items-center gap-2 self-start xl:self-auto">
          {(user.role === 'agent' || user.role === 'team_lead') && <AttendanceSelfToggle />}
          <NotificationBell />
          <DashboardDateRange
            customMonthStart={reportingPeriod.leadsFromIso}
            customMonthEnd={reportingPeriod.leadsToIso}
            value={dateRange}
            onChange={handleDateRangeChange}
          />
        </div>
      </div>

      {failed ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 p-6" role="alert">
          Could not load the Resume dashboard.
          <Button onClick={() => setAttempt(value => value + 1)}>Try again</Button>
        </Card>
      ) : (
        <>
          <ResumeTopMetrics metrics={dashboardData?.topMetrics} loading={loading} />
          <div className="grid gap-5 xl:grid-cols-5">
            <ResumeCharts stageDistribution={dashboardData?.stageDistribution} compliance={dashboardData?.complianceOverview} loading={loading} />
            <ResumeRecentActivity activities={dashboardData?.recentActivities} loading={loading} />
          </div>
          <ResumeIntakeChart intake={dashboardData?.intake} loading={loading} />
          <ResumeKpiTable kpiRows={dashboardData?.kpiRows} loading={loading} />
        </>
      )}
    </div>
  );
}

export default function ResumeDashboardPage() {
  return (
    <ProtectedRoute componentKey="resume-dashboard">
      <ResumeDashboardContent />
    </ProtectedRoute>
  );
}