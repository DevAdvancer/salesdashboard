import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { ResumeDashboardData } from '@/app/actions/resume-dashboard';

interface ResumeChartsProps {
  stageDistribution?: ResumeDashboardData['stageDistribution'];
  compliance?: ResumeDashboardData['complianceOverview'];
  loading?: boolean;
}

export function ResumeCharts({ stageDistribution = [], compliance, loading }: ResumeChartsProps) {
  const total = stageDistribution.reduce((sum, item) => sum + item.value, 0);
  let offset = 0;
  const segments = stageDistribution.filter(item => item.value).map(item => {
    const start = offset;
    offset += item.value / total * 100;
    return item.fill + ' ' + start + '% ' + offset + '%';
  });
  const decisions = [
    { label: 'Approved', value: compliance?.approved ?? 0, color: '#0eae99' },
    { label: 'Pending', value: compliance?.pending ?? 0, color: '#eaa032' },
    { label: 'Rejected', value: compliance?.rejected ?? 0, color: '#e05a68' },
    ...(compliance?.unknown ? [{ label: 'Unrecorded', value: compliance.unknown, color: '#94a3b8' }] : []),
  ];

  return (
    <Card className="min-w-0 shadow-sm xl:col-span-3">
      <CardHeader className="border-b">
        <CardTitle>Profile pipeline</CardTitle>
        <CardDescription>Current stages and compliance across all dates</CardDescription>
      </CardHeader>
      <CardContent className="pt-6">
        {loading ? <Skeleton className="h-80 w-full" /> : (
          <>
            <div className="grid items-center gap-6 sm:grid-cols-[minmax(8rem,2fr)_3fr]">
              <div className="mx-auto grid aspect-square w-full max-w-44 place-items-center rounded-full bg-muted"
                style={total ? { background: 'conic-gradient(' + segments.join(',') + ')' } : undefined}>
                <div className="flex size-[76%] flex-col items-center justify-center rounded-full bg-card">
                  <strong className="text-3xl tabular-nums">{total}</strong>
                  <span className="text-xs text-muted-foreground">{total === 1 ? 'Profile' : 'Profiles'}</span>
                </div>
              </div>
              <ul className="space-y-4 text-sm">
                {stageDistribution.map(item => (
                  <li key={item.name} className="flex items-center gap-2 tabular-nums" title={item.name}>
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: item.fill }} />
                    <span className="flex-1">{item.name}</span>
                    <strong>{item.value}</strong>
                    <span className="w-11 text-right text-xs text-muted-foreground">{total ? Math.round(item.value / total * 100) : 0}%</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="mt-6 space-y-4 border-t pt-5">
              <h3 className="text-sm font-semibold">Compliance review</h3>
              <div aria-hidden className="flex h-3 overflow-hidden rounded-full bg-muted">
                {decisions.map(item => <span key={item.label} style={{ flex: item.value, background: item.color }} />)}
              </div>
              <div className="flex flex-wrap justify-between gap-3 text-sm">
                {decisions.map(item => (
                  <span key={item.label} className="flex items-center gap-2">
                    <span className="size-2 rounded-full" style={{ background: item.color }} />
                    {item.label} <strong>{item.value}</strong>
                  </span>
                ))}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
