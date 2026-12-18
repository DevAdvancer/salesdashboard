import { Users, FileText, CheckCircle, Megaphone } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { ResumeDashboardData } from '@/app/actions/resume-dashboard';

const cards = [
  ['totalActive', 'Active profiles', Users, 'bg-sky-500/10 text-sky-700 dark:text-sky-300', 'Excludes placed and closed'],
  ['inTenureMaking', 'Tenure making', FileText, 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300', '2-hour SLA'],
  ['inMarketing', 'In Marketing', Megaphone, 'bg-purple-500/10 text-purple-700 dark:text-purple-300', 'Currently in Marketing'],
  ['placed', 'Placed', CheckCircle, 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300', 'All placements'],
] as const;

export function ResumeTopMetrics({ metrics, loading }: {
  metrics?: ResumeDashboardData['topMetrics']; loading?: boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Current profile counts">
      {cards.map(([key, label, Icon, tone, hint]) => (
        <Card key={key} className="min-w-0 space-y-2 p-4 shadow-sm sm:p-5">
          <div className="flex items-center justify-between gap-1 text-sm font-semibold">
            {label}<span className={'rounded-full p-2 ' + tone}><Icon className="size-4" /></span>
          </div>
          {loading || !metrics ? <Skeleton className="h-9 w-16" /> : <div className="text-3xl font-bold tabular-nums">{metrics[key]}</div>}
          <p className="text-xs text-muted-foreground">{hint}</p>
        </Card>
      ))}
    </div>
  );
}
