'use client';

import { useRef, useState } from 'react';
import { listTargetEmailRecipientsAction, sendTargetEmailToPersonAction } from '@/app/actions/report-email-settings';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import { getCurrentEasternIsoDate } from '@/lib/utils/eastern-date';
import { formatTargetValue } from '@/lib/utils/monthly-target';

type Recipient = Awaited<ReturnType<typeof listTargetEmailRecipientsAction>>[number];
type RowStatus = 'waiting' | 'sending' | 'sent' | 'failed';

/** Seconds to wait between two emails, so the mail server never sees a burst. */
const GAP_SECONDS = 50;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Sends each person their own target email, one at a time, with a live count. */
export function TargetEmailSender({ enabled }: { enabled: boolean }) {
  const { toast } = useToast();
  const [monthKey, setMonthKey] = useState(() => getCurrentEasternIsoDate().slice(0, 7));
  const [people, setPeople] = useState<Recipient[] | null>(null);
  const [status, setStatus] = useState<Record<string, RowStatus>>({});
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const stopRef = useRef(false);

  const key = (person: Recipient) => `${person.targetId}:${person.userId}`;
  const sent = Object.values(status).filter(value => value === 'sent').length;
  const failed = Object.values(status).filter(value => value === 'failed').length;
  const pendingCount = (people ?? []).filter(person => status[key(person)] !== 'sent').length;
  const monthLabel = /^\d{4}-\d{2}$/.test(monthKey)
    ? new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${monthKey}-01T12:00:00Z`))
    : monthKey;

  const load = async () => {
    setLoading(true);
    try {
      setPeople(await listTargetEmailRecipientsAction(monthKey));
      setStatus({});
    } catch (error) {
      toast({ title: 'Unable to load targets', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  const sendAll = async () => {
    if (!people?.length) return;
    setConfirmOpen(false);
    setSending(true);
    stopRef.current = false;
    const pending = people.filter(person => status[key(person)] !== 'sent');
    for (const [index, person] of pending.entries()) {
      if (index > 0) {
        for (let left = GAP_SECONDS; left > 0 && !stopRef.current; left--) {
          setCountdown(left);
          await wait(1000);
        }
        setCountdown(0);
      }
      if (stopRef.current) break;
      setStatus(current => ({ ...current, [key(person)]: 'sending' }));
      let ok = false;
      try {
        ok = await sendTargetEmailToPersonAction({ monthKey, targetId: person.targetId, userId: person.userId });
      } catch {
        ok = false;
      }
      setStatus(current => ({ ...current, [key(person)]: ok ? 'sent' : 'failed' }));
    }
    setCountdown(0);
    setSending(false);
  };

  if (!enabled) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Send target emails</CardTitle>
        <CardDescription>
          Sends every Sales person with a target their own separate email, one at a time, with a {GAP_SECONDS}-second gap between emails. Keep this page open until it finishes. Team leads also see their team&apos;s total. No CC.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="target-email-month">Month</Label>
            <Input id="target-email-month" type="month" value={monthKey} disabled={sending}
              onChange={event => { setMonthKey(event.target.value); setPeople(null); setStatus({}); }} />
          </div>
          <Button variant="outline" onClick={load} loading={loading} disabled={sending || !monthKey}>Load people</Button>
          {people && people.length > 0 && (sending
            ? <Button variant="destructive" onClick={() => { stopRef.current = true; }}>{countdown > 0 ? 'Stop' : 'Stop after this email'}</Button>
            : <Button onClick={() => setConfirmOpen(true)} disabled={sent === people.length}>{sent || failed ? 'Send remaining' : 'Send emails'}</Button>)}
        </div>

        {people && (
          <p className="text-sm font-medium">
            {people.length === 0 ? 'No one has a target for this month.' : `Sent ${sent} of ${people.length}${failed ? ` · Failed ${failed}` : ''}`}
            {countdown > 0 && <span className="ml-2 text-muted-foreground">· Next email in {countdown}s</span>}
          </p>
        )}

        {people && people.length > 0 && (
          <div className="max-h-80 overflow-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted text-left">
                <tr><th className="p-2">Name</th><th className="p-2">Target</th><th className="p-2">Team</th><th className="p-2">Status</th></tr>
              </thead>
              <tbody>
                {people.map(person => {
                  const rowStatus = status[key(person)] ?? 'waiting';
                  return (
                    <tr key={key(person)} className="border-t">
                      <td className="p-2">{person.name}{person.isTeamLead ? ' (Team Lead)' : ''}<div className="text-xs text-muted-foreground">{person.email}</div></td>
                      <td className="p-2">{formatTargetValue(person.amount, person.metric)}</td>
                      <td className="p-2">{person.teamLeadName}</td>
                      <td className={`p-2 capitalize ${rowStatus === 'failed' ? 'text-destructive' : rowStatus === 'sent' ? 'text-green-600' : 'text-muted-foreground'}`}>{rowStatus}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Send target emails?</DialogTitle>
            <DialogDescription>
              {pendingCount} separate {pendingCount === 1 ? 'email' : 'emails'} for {monthLabel} will be sent one at a time, {GAP_SECONDS} seconds apart
              (about {Math.ceil(((pendingCount - 1) * GAP_SECONDS) / 60)} min). Keep this page open.
              Each person gets only their own target, with no CC.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button onClick={sendAll}>Send {pendingCount} {pendingCount === 1 ? 'email' : 'emails'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
