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
  const [selection, setSelection] = useState<Recipient | 'all' | null>(null);
  const [individual, setIndividual] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const stopRef = useRef(false);

  const busy = sending || loading;
  const recipientCount = people?.length;

  const key = (person: Recipient) => `${person.targetId}:${person.userId}`;
  const sent = Object.values(status).filter(value => value === 'sent').length;
  const failed = Object.values(status).filter(value => value === 'failed').length;
  const pendingCount = (people ?? []).filter(person => status[key(person)] !== 'sent').length;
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

  const sendSelected = async () => {
    if (!people?.length || !selection || busy) return;
    const single = selection !== 'all';
    const pending = selection === 'all'
      ? people.filter(person => status[key(person)] !== 'sent')
      : [selection];
    setSelection(null);
    setIndividual(single);
    setSending(true);
    stopRef.current = false;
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
      // A failed resend must not put an already delivered recipient back in the bulk queue.
      const previouslySent = status[key(person)] === 'sent';
      setStatus(current => ({ ...current, [key(person)]: ok || previouslySent ? 'sent' : 'failed' }));
      if (single) {
        toast({
          title: ok ? 'Target email sent' : previouslySent ? 'Resend failed' : 'Target email failed',
          description: person.email,
          variant: ok ? 'default' : 'destructive',
        });
      }
    }
    setCountdown(0);
    setIndividual(false);
    setSending(false);
  };

  if (!enabled) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Send target emails</CardTitle>
        <CardDescription>
          Send a monthly target to one person or email everyone individually, {GAP_SECONDS} seconds apart.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="target-email-month">Month</Label>
            <Input id="target-email-month" type="month" value={monthKey} disabled={busy}
              onChange={event => { setMonthKey(event.target.value); setPeople(null); setStatus({}); }} />
          </div>
          <Button variant="outline" onClick={load} loading={loading} disabled={busy || !monthKey}>Load people</Button>
          {recipientCount ? (sending && !individual
            ? <Button variant="destructive" onClick={() => { stopRef.current = true; }}>{countdown > 0 ? 'Stop' : 'Stop after this email'}</Button>
            : <Button onClick={() => setSelection('all')} disabled={busy || pendingCount === 0}>{sent || failed ? 'Send remaining' : 'Send to all'}</Button>) : null}
        </div>

        {people && (
          <p className="text-sm font-medium">
            {people.length === 0 ? 'No one has a target for this month.' : `Sent ${sent} of ${people.length}${failed ? ` · Failed ${failed}` : ''}`}
            {countdown > 0 && <span className="ml-2 text-muted-foreground">· Next email in {countdown}s</span>}
          </p>
        )}

        {recipientCount ? (
          <div className="max-h-80 overflow-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted text-left">
                <tr><th className="p-2">Name</th><th className="p-2">Target</th><th className="p-2">Team</th><th className="p-2">Status</th><th className="p-2 text-right">Action</th></tr>
              </thead>
              <tbody>
                {people.map(person => {
                  const rowStatus = status[key(person)] ?? 'waiting';
                  const action = rowStatus === 'sent' ? 'Resend' : rowStatus === 'failed' ? 'Retry' : 'Send';
                  return (
                    <tr key={key(person)} className="border-t">
                      <td className="p-2">{person.name}{person.isTeamLead ? ' (Team Lead)' : ''}<div className="text-xs text-muted-foreground">{person.email}</div></td>
                      <td className="p-2">{formatTargetValue(person.amount, person.metric)}</td>
                      <td className="p-2">{person.teamLeadName}</td>
                      <td className={`p-2 capitalize ${rowStatus === 'failed' ? 'text-destructive' : rowStatus === 'sent' ? 'text-green-600' : 'text-muted-foreground'}`}>{rowStatus}</td>
                      <td className="p-2 text-right">
                        <Button type="button" variant="outline" size="sm" disabled={busy}
                          aria-label={`${action} target to ${person.name}`} onClick={() => setSelection(person)}>
                          {action}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </CardContent>

      {selection && (
        <TargetConfirmation selection={selection} monthKey={monthKey} pendingCount={pendingCount}
          resend={selection !== 'all' && status[key(selection)] === 'sent'} busy={busy}
          onCancel={() => setSelection(null)} onConfirm={sendSelected} />
      )}
    </Card>
  );
}

function TargetConfirmation({ selection, monthKey, pendingCount, resend, busy, onCancel, onConfirm }: {
  selection: Recipient | 'all';
  monthKey: string;
  pendingCount: number;
  resend: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const monthLabel = /^\d{4}-\d{2}$/.test(monthKey)
    ? new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${monthKey}-01T12:00:00Z`))
    : monthKey;

  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          {selection !== 'all' ? (
            <>
              <DialogTitle>{resend ? 'Resend' : 'Send'} monthly target?</DialogTitle>
              <DialogDescription className="break-words">
                Send the {monthLabel} target only to {selection.name} ({selection.email})?
              </DialogDescription>
            </>
          ) : (
            <>
              <DialogTitle>Send target emails?</DialogTitle>
              <DialogDescription>
                {pendingCount} separate {pendingCount === 1 ? 'email' : 'emails'} for {monthLabel} will be sent one at a time, {GAP_SECONDS} seconds apart
                (about {Math.ceil(((pendingCount - 1) * GAP_SECONDS) / 60)} min). Keep this page open.
                Each person gets only their own target, with no CC.
              </DialogDescription>
            </>
          )}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button onClick={onConfirm} disabled={busy}>
            {selection === 'all' ? `Send ${pendingCount} ${pendingCount === 1 ? 'email' : 'emails'}` : 'Send to this person'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
