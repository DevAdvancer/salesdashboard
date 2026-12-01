'use client';

import Link from 'next/link';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { endOfMonth, endOfWeek, format, parseISO, startOfMonth, startOfWeek } from 'date-fns';
import { Download, ExternalLink } from 'lucide-react';
import { addLinkedinConversationMessageAction, exportLinkedinConversationsAction, getLinkedinConversationAction, listLinkedinConversationsAction } from '@/app/actions/linkedin/conversations';
import { ProtectedRoute } from '@/components/protected-route';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useLinkedinConversationAccess } from '@/lib/hooks/use-linkedin-conversation-access';
import { useAuth } from '@/lib/contexts/auth-context';
import { getCurrentEasternIsoDate } from '@/lib/utils/eastern-date';
import { getLinkedinRequestDateFilterValue } from '@/lib/utils/linkedin-request-dates';
import { normalizeProfileUrl } from '@/lib/utils/linkedin-extension-url';
import { getErrorMessage } from '@/lib/utils';
import { type LinkedinConversation, type LinkedinConversationListItem, type LinkedinConversationMode } from '@/lib/types/linkedin-conversation';
import { buildLinkedinConversationWorkbook } from '@/lib/utils/linkedin-conversation-workbook';

type RangePreset = 'Day' | 'Week' | 'Month' | 'Custom range';
type Transcript = Awaited<ReturnType<typeof getLinkedinConversationAction>>;
type ExportRows = Awaited<ReturnType<typeof exportLinkedinConversationsAction>>;
type Cursor = Awaited<ReturnType<typeof listLinkedinConversationsAction>>['nextCursor'];
const presets: RangePreset[] = ['Day', 'Week', 'Month', 'Custom range'];
const selectStyle = 'h-9 rounded-md border bg-background px-3 text-sm';

function presetRange(preset: Exclude<RangePreset, 'Custom range'>) {
  const today = getCurrentEasternIsoDate();
  const date = parseISO(today);
  if (preset === 'Day') return { start: today, end: today };
  const week = { weekStartsOn: 1 } as const;
  return { start: format(preset === 'Week' ? startOfWeek(date, week) : startOfMonth(date), 'yyyy-MM-dd'),
    end: format(preset === 'Week' ? endOfWeek(date, week) : endOfMonth(date), 'yyyy-MM-dd') };
}

async function downloadWorkbook(rows: ExportRows, filename: string) {
  const XLSX = await import('xlsx');
  XLSX.writeFile(buildLinkedinConversationWorkbook(XLSX, rows), filename, { bookType: 'xlsx' });
}

function ConversationDetail({ item }: { item: LinkedinConversation }) {
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [pasteDate, setPasteDate] = useState<string>();
  const [text, setText] = useState('');
  const [pendingMessage, setPendingMessage] = useState<{ id: string; date: string }>();
  const [saving, setSaving] = useState(false);
  const { id, requestId } = item;

  useEffect(() => {
    let cancelled = false;
    void getLinkedinConversationAction({ requestId, conversationId: id }).then(data => {
      if (!cancelled) setTranscript(data);
    }).catch(error => {
      if (!cancelled) { setTranscript(null); setError(getErrorMessage(error)); }
    });
    return () => { cancelled = true; };
  }, [requestId, id, refresh]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const message = pendingMessage ?? { id: crypto.randomUUID(), date: pasteDate ?? getCurrentEasternIsoDate() };
    setPendingMessage(message);
    setError('');
    setSaving(true);
    try {
      await addLinkedinConversationMessageAction({ requestId, conversationId: id, ...message, direction: 'transcript', text });
      setText('');
      setPasteDate(undefined);
      setPendingMessage(undefined);
      setRefresh(value => value + 1);
    } catch (error) { setError(getErrorMessage(error)); }
    finally { setSaving(false); }
  }

  let profileUrl: string | undefined;
  try { profileUrl = normalizeProfileUrl(item.targetUrl); } catch { /* Legacy profile text can still be displayed. */ }

  return <>
    <DialogHeader className="min-w-0 pr-12">
      <DialogTitle className="flex flex-wrap items-center gap-2">{item.company} <Badge variant="outline" className="capitalize">{item.status}</Badge></DialogTitle>
      {profileUrl ? <a className="inline-flex items-center gap-1 break-all text-sm underline" href={profileUrl} target="_blank" rel="noreferrer">
        {item.targetUrl} <ExternalLink className="size-3 shrink-0" />
      </a> : <p className="break-all text-sm">{item.targetUrl}</p>}
    </DialogHeader>
    <div className="space-y-4 text-sm">
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!transcript && !error && <p>Loading conversation…</p>}
      {transcript && <>
        <section className="space-y-2 rounded-md border bg-muted/30 p-3">
          <h2 className="font-medium">Initial invitation text</h2>
          <p className="whitespace-pre-wrap break-words">{transcript.initialText || 'No invitation text was recorded.'}</p>
        </section>
        <section className="space-y-2">
          <h2 className="font-medium">Follow-up messages</h2>
          {transcript.messages.length === 0 && <p className="text-muted-foreground">No follow-up messages yet.</p>}
          {transcript.messages.map(message => <article key={message.id} className="space-y-1 rounded-md border p-3">
            <p className="text-xs text-muted-foreground">{message.date} ET</p>
            <p className="whitespace-pre-wrap break-words">{message.text}</p>
          </article>)}
        </section>
        {transcript.conversation.canAppend && <form onSubmit={event => void save(event)} className="space-y-3 border-t pt-4">
          <div className="space-y-1">
            <Label htmlFor="message-text">Conversation text</Label>
            <Textarea id="message-text" value={text} placeholder="Paste the LinkedIn conversation"
              onPaste={event => {
                if (event.clipboardData.getData('text/plain').trim()) setPasteDate(getCurrentEasternIsoDate());
              }}
              onChange={event => {
                setText(event.target.value);
                setPendingMessage(undefined);
                if (!event.target.value.trim()) setPasteDate(undefined);
              }}
              rows={6} disabled={saving} required />
          </div>
          <Button type="submit" disabled={saving || !text.trim()}>
            {saving ? 'Saving…' : 'Save conversation'}
          </Button>
        </form>}
      </>}
    </div>
  </>;
}

function ConversationTable({ rows, mode, showSender, onOpen, selection }: {
  rows: LinkedinConversationListItem[];
  mode: LinkedinConversationMode;
  showSender: boolean;
  onOpen: (row: LinkedinConversationListItem, trigger: HTMLButtonElement) => void;
  selection: { ids: Set<string>; toggle: (id: string, checked: boolean) => void };
}) {
  return <Table>
    <TableHeader>
      <TableRow>
        <TableHead scope="col" className="w-10"><span className="sr-only">Select for export</span></TableHead>
        <TableHead scope="col">Company</TableHead>
        <TableHead scope="col">LinkedIn profile</TableHead>
        {showSender && <TableHead scope="col">Sender</TableHead>}
        <TableHead scope="col">Status</TableHead>
        <TableHead scope="col">{mode === 'accepted' ? 'Accepted' : 'Sent'} (ET)</TableHead>
        <TableHead scope="col"><span className="sr-only">Conversation</span></TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {rows.map(row => <TableRow key={row.id} className="cursor-default">
        <TableCell>
          <input type="checkbox" className="size-4" aria-label={`Select ${row.company} ${row.targetUrl} for export`}
            checked={selection.ids.has(row.id)} onChange={event => selection.toggle(row.id, event.target.checked)} />
        </TableCell>
        <TableCell className="font-medium">{row.company}</TableCell>
        <TableCell className="min-w-40 max-w-md break-all text-muted-foreground">{row.targetUrl}</TableCell>
        {showSender && <TableCell>{row.agent}</TableCell>}
        <TableCell><Badge variant="outline" className="capitalize">{row.status}</Badge></TableCell>
        <TableCell className="whitespace-nowrap">{mode === 'accepted' && row.acceptedAt
          ? getCurrentEasternIsoDate(new Date(row.acceptedAt)) : getLinkedinRequestDateFilterValue(row.dateSent)}</TableCell>
        <TableCell className="text-right">
          <Button variant="outline" size="sm" aria-haspopup="dialog"
            aria-label={`Open conversation for ${row.company} ${row.targetUrl}`} onClick={event => onOpen(row, event.currentTarget)}>
            Open conversation
          </Button>
        </TableCell>
      </TableRow>)}
    </TableBody>
  </Table>;
}

function LinkedinConversationsContent() {
  const params = useSearchParams();
  const { user } = useAuth();
  const showSender = Boolean(user && ['admin', 'developer', 'monitor', 'operations', 'team_lead'].includes(user.role));
  const viewerId = user?.$id;
  const requestId = params.get('request');
  const date = params.get('date');
  const focusedDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
  const [mode, setMode] = useState<LinkedinConversationMode>(params.get('view') === 'sent' ? 'sent' : 'accepted');
  const [preset, setPreset] = useState<RangePreset>(focusedDate ? 'Custom range' : 'Day');
  const [{ start, end }, setRange] = useState(() => focusedDate ? { start: focusedDate, end: focusedDate } : presetRange('Day'));
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [rows, setRows] = useState<LinkedinConversationListItem[]>([]);
  const [cursors, setCursors] = useState<Cursor[]>([null]);
  const [nextCursor, setNextCursor] = useState<Cursor>(null);
  const [active, setActive] = useState<LinkedinConversation | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const openedRequest = useRef<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const cursor = cursors.at(-1) ?? undefined;

  function resetPage() {
    setCursors([null]);
    setSelected(new Set());
  }

  function changeMode(nextMode: LinkedinConversationMode) {
    if (mode === nextMode) return;
    resetPage();
    setMode(nextMode);
  }

  useEffect(() => {
    let cancelled = false;
    setError('');
    setNotice('');
    setLoading(true);
    setRows([]);
    setNextCursor(null);
    setActive(null);
    if (!start || !end || start > end) {
      setError('Choose a valid start and end date.');
      setLoading(false);
      return;
    }
    const focusRequestId = !cursor && mode === 'accepted' && requestId && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/.test(requestId) &&
      requestId !== openedRequest.current ? requestId : undefined;
    void listLinkedinConversationsAction({ mode, start, end, search: appliedSearch, cursor, focusRequestId }).then(data => {
      if (cancelled) return;
      setRows(data.rows);
      setNextCursor(data.nextCursor);
      if (data.focused) {
        openedRequest.current = data.focused.requestId;
        opener.current = null;
        setActive(data.focused);
      }
    }).catch(error => { if (!cancelled) setError(getErrorMessage(error)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [mode, start, end, appliedSearch, cursor, requestId, viewerId]);

  async function download() {
    setExporting(true);
    setError('');
    setNotice('');
    try {
      const data = await exportLinkedinConversationsAction({ mode, start, end, search: appliedSearch }, selected.size ? [...selected] : undefined);
      if (!data.length) { setNotice('No matching requests to export.'); return; }
      await downloadWorkbook(data, `linkedin-${mode}-${start}-to-${end}.xlsx`);
    } catch (error) { setError(getErrorMessage(error)); }
    finally { setExporting(false); }
  }

  function openConversation(row: LinkedinConversationListItem, trigger: HTMLButtonElement) {
    opener.current = trigger;
    setActive(row);
  }

  function selectRow(id: string, checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }

  return <div className="container mx-auto max-w-7xl space-y-5">
    <header className="flex flex-wrap items-center gap-3">
      <h1 className="text-3xl font-semibold">Accepted Connections</h1>
      <Link className="ml-auto text-sm underline" href={user?.role === 'admin' ? '/linkedin-reports' : '/linkedin-requests'}>
        {user?.role === 'admin' ? 'LinkedIn Reports' : 'LinkedIn Requests'}
      </Link>
    </header>
    <div className="flex gap-2" aria-label="Request view">
      <Button variant={mode === 'accepted' ? 'default' : 'outline'} onClick={() => changeMode('accepted')} aria-pressed={mode === 'accepted'}>Accepted connections</Button>
      <Button variant={mode === 'sent' ? 'default' : 'outline'} onClick={() => changeMode('sent')} aria-pressed={mode === 'sent'}>Sent requests</Button>
    </div>
    <Card>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-2"><Label htmlFor="conversation-range">Date range</Label>
            <select id="conversation-range" value={preset} className={selectStyle} onChange={event => {
              const value = event.target.value as RangePreset;
              setPreset(value);
              if (value !== 'Custom range') { resetPage(); setRange(presetRange(value)); }
            }}>{presets.map(value => <option key={value}>{value}</option>)}</select></div>
          <div className="space-y-2"><Label htmlFor="conversation-start">Start date (ET)</Label>
            <Input id="conversation-start" type="date" value={start} onChange={event => { resetPage(); setPreset('Custom range'); setRange({ start: event.target.value, end }); }} /></div>
          <div className="space-y-2"><Label htmlFor="conversation-end">End date (ET)</Label>
            <Input id="conversation-end" type="date" value={end} onChange={event => { resetPage(); setPreset('Custom range'); setRange({ start, end: event.target.value }); }} /></div>
          <Button variant="outline" disabled={loading || exporting || (!rows.length && !selected.size)} onClick={() => void download()}>
            <Download className="size-4" />{exporting ? 'Exporting…' : selected.size ? `Export selected (${selected.size})` : 'Export Excel'}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Filtered by {mode === 'sent' ? 'invitation sent date' : 'acceptance date'}. Exports include the full saved conversation.</p>
        <form className="flex max-w-lg gap-2" onSubmit={event => {
          event.preventDefault();
          if (appliedSearch !== search.trim()) { resetPage(); setAppliedSearch(search.trim()); }
        }}>
          <Input aria-label="Profile URL, company, or sender name" placeholder="Profile URL, company, or sender name" value={search} maxLength={300} onChange={event => setSearch(event.target.value)} />
          <Button type="submit" variant="outline">Search</Button>
        </form>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="text-sm">{notice}</p>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>{mode === 'accepted' ? 'Connections' : 'Invitations'}</CardTitle></CardHeader>
      <CardContent>
        {loading ? <p role="status" className="text-sm">Loading requests…</p> : !rows.length && !error ?
          <p className="text-sm text-muted-foreground">{appliedSearch ? 'No requests match these filters.' :
            mode === 'sent' ? 'No invitations sent in the selected dates.' : 'No connections accepted in the selected dates.'}</p> : null}
        {!loading && rows.length > 0 && <ConversationTable rows={rows} mode={mode} showSender={showSender}
          onOpen={openConversation} selection={{ ids: selected, toggle: selectRow }} />}
        {(rows.length > 0 || cursors.length > 1) && <nav aria-label="Request pages" className="mt-4 flex flex-wrap items-center justify-end gap-3">
          <span className="text-sm text-muted-foreground" aria-live="polite">Page {cursors.length}</span>
          <Button variant="outline" size="sm" disabled={loading || cursors.length === 1}
            onClick={() => setCursors(previous => previous.slice(0, -1))}>Previous</Button>
          <Button variant="outline" size="sm" disabled={loading || !nextCursor}
            onClick={() => { if (nextCursor) setCursors(previous => [...previous, nextCursor]); }}>Next</Button>
        </nav>}
      </CardContent>
    </Card>
    <Dialog open={Boolean(active)} onOpenChange={open => { if (!open) setActive(null); }}>
      {active && <DialogContent aria-describedby={undefined}
        className="max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-3xl overflow-y-auto"
        onCloseAutoFocus={event => { if (opener.current?.isConnected) { event.preventDefault(); opener.current.focus(); } }}>
        <ConversationDetail key={active.id} item={active} />
      </DialogContent>}
    </Dialog>
  </div>;
}

function LinkedinConversationGate() {
  const enabled = useLinkedinConversationAccess();
  if (enabled === null) return <p role="status">Checking conversation access…</p>;
  if (!enabled) return <div className="space-y-3"><h1 className="text-2xl font-semibold">Conversation access required</h1>
    <Link href="/dashboard" className="text-sm underline">Back to dashboard</Link></div>;
  return <Suspense fallback={<p role="status">Loading connections…</p>}><LinkedinConversationsContent /></Suspense>;
}

export default function LinkedinConversationsPage() {
  return <ProtectedRoute componentKey="linkedin-conversations"><LinkedinConversationGate /></ProtectedRoute>;
}
