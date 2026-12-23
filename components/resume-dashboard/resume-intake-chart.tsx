'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { ResumeDashboardData } from '@/app/actions/resume-dashboard';

const sources = [
  { key: 'fromCalls', label: 'From Sales Calls', color: 'bg-sky-500' },
  { key: 'fromResumeAdmin', label: 'From Resume Admin', color: 'bg-teal-500' },
  { key: 'created', label: 'Created Manually', color: 'bg-violet-500' },
] as const;

export function ResumeIntakeChart({ intake, loading }: {
  intake?: ResumeDashboardData['intake'];
  loading: boolean;
}) {
  const [selected, setSelected] = useState<(typeof sources)[number] | null>(null);
  const scale = Math.max(1, intake?.fromCalls ?? 0, intake?.fromResumeAdmin ?? 0, intake?.created ?? 0);
  const people = selected ? (intake?.people ?? [])
    .filter(row => row[selected.key] > 0)
    .sort((a, b) => b[selected.key] - a[selected.key] || a.name.localeCompare(b.name)) : [];

  return (
    <Card>
      <CardHeader><CardTitle>New Resume Profiles</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {loading ? <Skeleton className="h-28 w-full" /> : sources.map(source => {
          const count = intake?.[source.key] ?? 0;
          return (
            <Button key={source.key} variant="ghost" onClick={() => setSelected(source)}
              className="h-auto w-full flex-col items-stretch gap-2 py-3"
              aria-label={`${source.label}, ${count} profiles. View counts by person.`}>
              <span className="flex w-full justify-between gap-4">
                <span>{source.label}</span><span className="tabular-nums">{count}</span>
              </span>
              <span aria-hidden="true" className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
                <span className={`block h-full rounded-full ${source.color}`} style={{ width: `${count / scale * 100}%` }} />
              </span>
            </Button>
          );
        })}
      </CardContent>
      <Dialog open={Boolean(selected) && !loading} onOpenChange={open => { if (!open) setSelected(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selected?.label}</DialogTitle>
            <DialogDescription>Profile counts by person for the selected dates.</DialogDescription>
          </DialogHeader>
          {selected && people.length > 0 ? (
            <div className="max-h-[55vh] overflow-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left"><th className="p-2">Person</th><th className="p-2 text-right">Profiles</th></tr></thead>
                <tbody>
                  {people.map(person => (
                    <tr key={person.personId} className="border-b last:border-0">
                      <td className="p-2">{person.name}</td>
                      <td className="p-2 text-right tabular-nums">{person[selected.key]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-sm text-muted-foreground">No profiles in this date range.</p>}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
