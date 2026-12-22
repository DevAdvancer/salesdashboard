'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import Link from 'next/link';
import { PhoneCall, ArrowRight, FileText, Megaphone, ShieldCheck, Clock } from 'lucide-react';
import type { ResumeDashboardData } from '@/app/actions/resume-dashboard';
import { formatDistanceToNow } from 'date-fns';

interface ResumeRecentActivityProps {
  activities?: ResumeDashboardData['recentActivities'];
  loading?: boolean;
}

export function ResumeRecentActivity({ activities, loading }: ResumeRecentActivityProps) {
  return (
    <Card className="min-w-0 xl:col-span-2 shadow-sm">
      <CardHeader>
        <CardTitle>Recent Activity</CardTitle>
      </CardHeader>
      <CardContent>
        {loading || !activities ? (
          <div className="space-y-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center space-x-4">
                <Skeleton className="h-10 w-10 rounded-full" />
                <div className="space-y-2 flex-1">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
              </div>
            ))}
          </div>
        ) : activities.length === 0 ? (
          <div className="py-4 text-sm text-muted-foreground">
            No recent activity found.
          </div>
        ) : (
          <ol className="divide-y">
            {activities.map((activity) => {
              let Icon = FileText;
              let iconBg = 'bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400';
              let description = '';

              switch (activity.type) {
                case 'created':
                  Icon = FileText;
                  iconBg = 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400';
                  description = 'Profile created for';
                  break;
                case 'from_call':
                  Icon = PhoneCall;
                  description = 'Created from a Sales call for';
                  break;
                case 'stage_changed':
                  Icon = ArrowRight;
                  description = `Moved to ${activity.stage} ·`;
                  break;
                case 'marketing':
                  Icon = Megaphone;
                  iconBg = 'bg-purple-100 text-purple-600 dark:bg-purple-900/30 dark:text-purple-400';
                  description = 'Moved to Marketing';
                  break;
                case 'compliance_approved':
                  Icon = ShieldCheck;
                  iconBg = 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400';
                  description = 'Compliance approved';
                  break;
              }

              return (
                <li key={activity.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <div className={`shrink-0 p-2 rounded-full ${iconBg} mt-0.5`}>
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                    <p className="text-sm leading-5 text-foreground">
                      {description}{' '}<Link href={`/resume/${activity.profileId}`} className="font-semibold hover:underline">{activity.candidateName}</Link>
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs leading-5 text-muted-foreground">
                      <span>{activity.type === 'created' || activity.type === 'from_call'
                        ? activity.agentName : activity.agentName === 'Unassigned' ? 'Unassigned' : 'Assigned to ' + activity.agentName}</span>
                      <time dateTime={activity.timestamp} className="inline-flex items-center gap-1">
                        <Clock aria-hidden className="size-3" />
                        {formatDistanceToNow(new Date(activity.timestamp), { addSuffix: true })}
                      </time>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
