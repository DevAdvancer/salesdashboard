"use client";

import { resumeCallSource } from '@/lib/utils/resume-call-source';
import { canAssignCalls, canAssignResumeProfiles } from '@/lib/utils/call-assignment';
import { CrmSelect } from '@/components/ui/crm-select';

import { useCallback, useEffect, useRef, useState, Fragment } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableSkeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/contexts/auth-context";
import {
  CALL_REQUEST_STATUSES,
  type CallRequest,
  type CallRequestChatMessage,
  type CallRequestChecklistItem,
  type CallRequestStatus,
} from "@/lib/types";
import {
  assignCallRequestAction,
  getCallRequestOptionsAction,
  listCallRequestsAction,
  updateCallRequestStatusAction,
  createProfileFromCallRequestAction,
  type CallRequestUserOption,
} from "@/app/actions/call-requests";
import { CallRequestChat } from "@/components/call-request-chat";
import { useRealtimeCollection } from "@/lib/hooks/use-realtime-collection";
import { COLLECTIONS } from "@/lib/appwrite";

const STATUS_LABELS: Record<CallRequestStatus, string> = {
  not_called: "Not called",
  pending_documents: "Pending Documents",
  call_done: "Call done",
  moved_to_marketing: "Moved to Marketing",
};

const STATUS_BADGE: Record<CallRequestStatus, string> = {
  not_called: "bg-secondary text-secondary-foreground",
  pending_documents: "bg-amber-100 text-amber-800",
  call_done: "bg-emerald-100 text-emerald-800",
  moved_to_marketing: "bg-indigo-100 text-indigo-800",
};

function parse<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function CallsContent() {
  const { user } = useAuth();
  const router = useRouter();
  const [requests, setRequests] = useState<CallRequest[]>([]);
  const [options, setOptions] = useState<CallRequestUserOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openChatId, setOpenChatId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");

  const canAssign = !!user && canAssignCalls(user);
  const canSeeOwners = !!user && canAssignResumeProfiles(user);
  const [statusFilter, setStatusFilter] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const result = await listCallRequestsAction(appliedSearch, statusFilter, ownerFilter, page);
      if (current !== sequence.current) return;
      if (page && !result.rows.length) { setPage(page - 1); return; }
      setRequests(result.rows);
      setTotal(result.total);
      setPageSize(result.pageSize);
    } catch (e: unknown) {
      if (current === sequence.current) setError(e instanceof Error ? e.message : "Failed to load call requests.");
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [appliedSearch, statusFilter, ownerFilter, page]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; };
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    if (!canSeeOwners) return;
    Promise.resolve().then(() => cancelled ? null : getCallRequestOptionsAction())
      .then((opts) => { if (opts && !cancelled) setOptions(opts); })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load call requests.");
      });
    return () => { cancelled = true; };
  }, [canSeeOwners]);

  useRealtimeCollection(COLLECTIONS.CALL_REQUESTS, () => {
    void load();
  });

  const changeStatus = async (requestId: string, status: CallRequestStatus) => {
    try {
      setBusyId(requestId);
      setError(null);
      const updated = await updateCallRequestStatusAction({ requestId, status });
      if (statusFilter && statusFilter !== updated.status) { await load(); return; }
      setRequests(previous => previous.map(row => row.$id === updated.requestId
        ? { ...row, status: updated.status, chat: JSON.stringify([...parse<CallRequestChatMessage>(row.chat), ...(updated.message ? [updated.message] : [])]) } : row));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to update status.");
    } finally {
      setBusyId(null);
    }
  };

  const assign = async (request: CallRequest, assignedToId: string) => {
    if (!assignedToId) return;
    try {
      setError(null);
      setBusyId(request.$id);
      const saved = await assignCallRequestAction({ requestId: request.$id, assignedToId, previousOwnerId: request.assignedToId ?? null });
      if (ownerFilter && ownerFilter !== 'assigned' && ownerFilter !== saved.assignedToId) {
        await load();
      } else {
        setRequests(rows => rows.map(row => row.$id === saved.requestId
          ? { ...row, assignedToId: saved.assignedToId, assignedToName: saved.assignedToName } : row)
          .sort((a, b) => Number(Boolean(a.assignedToId)) - Number(Boolean(b.assignedToId))));
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to assign.");
    } finally {
      setBusyId(null);
    }
  };

  const createProfile = async (requestId: string) => {
    if (canSeeOwners) {
      router.push('/resume/new?callRequestId=' + encodeURIComponent(requestId));
      return;
    }
    setBusyId(requestId);
    try {
      const profile = await createProfileFromCallRequestAction(requestId);
      router.push('/resume/' + profile.$id);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not create profile.');
    } finally { setBusyId(null); }
  };

  return (
    <div className="container mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold mb-1">Calls</h1>
          <p className="text-muted-foreground">
            Incoming call requests from the Sales team.
          </p>
        </div>
        <form className="flex w-full items-center gap-2 sm:w-auto" onSubmit={event => { event.preventDefault(); setPage(0); setAppliedSearch(search.trim()); }}>
          <Input 
            aria-label="Client name" placeholder="Search client..."
            value={search} 
            onChange={(e) => setSearch(e.target.value)} 
          />
          <Button type="submit">
            Search
          </Button>
          <Button type="button" variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className="h-4 w-4 mr-1" />
            {loading ? "Refreshing..." : "Refresh"}
          </Button>
        </form>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <CrmSelect aria-label="Call status" value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(0); }}>
          <option value="">All statuses</option>
          {CALL_REQUEST_STATUSES.filter(s => s !== 'moved_to_marketing').map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
        </CrmSelect>
        {canSeeOwners && <CrmSelect aria-label="Call owner" value={ownerFilter} onChange={e => { setOwnerFilter(e.target.value); setPage(0); }}>
          <option value="">All assignments</option>
          <option value="unassigned">Unassigned</option>
          <option value="assigned">Assigned</option>
          {options.map(o => <option key={o.$id} value={o.$id}>{o.$id === user?.$id ? "My calls" : o.name}</option>)}
        </CrmSelect>}
        <Button variant="ghost" onClick={() => { setSearch(""); setAppliedSearch(""); setStatusFilter(""); setOwnerFilter(""); setPage(0); }}>Clear filters</Button>
        <span className="ml-auto text-sm text-muted-foreground">{total} {total === 1 ? "call" : "calls"}</span>
      </div>

      {error && (
        <div className="p-3 border border-red-200 bg-red-50 rounded-md text-sm text-red-700">
          {error}
        </div>
      )}

      <Card>
        {loading ? (
          <div className="p-4">
            <TableSkeleton rows={5} />
          </div>
        ) : (
          <div className="@container overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left p-3 font-semibold">Client</th>
                  <th className="text-left p-3 font-semibold">Requested By</th>
                  <th className="text-left p-3 font-semibold">Status</th>
                  <th className="text-left p-3 font-semibold">Assigned To</th>
                  <th className="text-left p-3 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-muted-foreground">
                      No calls match this view.
                    </td>
                  </tr>
                ) : (
                  requests.map((r) => {
                    const chat = parse<CallRequestChatMessage>(r.chat);
                    const contactPhone = chat.find(message => message.team === 'system' && message.contactPhone)?.contactPhone;
                    const completedBy = [...chat].reverse().find(message => message.team === 'system' && message.body === 'Status changed to "Call done".')?.senderName;
                    const docs = parse<CallRequestChecklistItem>(r.documentsChecklist);
                    const confirmedCount = docs.filter(doc => doc.confirmed).length;
                    const notApplicableCount = docs.filter(doc => doc.notApplicable).length;
                    const open = openChatId === r.$id;
                    const rowBusy = busyId === r.$id;
                    const owner = options.find(o => o.$id === r.assignedToId);
                    const locked = user?.role === 'team_lead' && owner?.role === 'senior_tl';
                    return (
                      <Fragment key={r.$id}>
                        <tr className="border-b last:border-0 border-border align-top">
                          <td className="p-3">
                            <p className="font-medium">{r.clientName}</p>
                            {contactPhone && <p className="text-xs text-muted-foreground">{contactPhone}</p>}
                            {rowBusy && <span role="status" className="text-xs text-muted-foreground">Saving…</span>}
                            {docs.length > 0 && (
                              <p className="text-[11px] text-muted-foreground mt-1">
                                {confirmedCount} document{confirmedCount !== 1 ? "s" : ""} confirmed
                                {notApplicableCount > 0 && ` · ${notApplicableCount} not applicable`}
                              </p>
                            )}
                          </td>
                          <td className="p-3 text-sm">{r.requestedByName}<div className="text-xs text-muted-foreground">{resumeCallSource(r.leadId) === 'resume_admin' ? 'Resume Admin' : 'Sales'}</div></td>
                          <td className="p-3">
                            {r.status === 'call_done' && completedBy && <p className="mb-1 text-xs text-muted-foreground">Completed by {completedBy}</p>}
                            {r.status === 'moved_to_marketing' ? (
                              <span className={`inline-block rounded-full px-3 py-1.5 text-xs font-semibold ${STATUS_BADGE[r.status]}`}>
                                {STATUS_LABELS[r.status]}
                              </span>
                            ) : (
                              <>
                                <CrmSelect
                                  className="flex h-9 w-full rounded-2xl border border-transparent bg-[var(--input)] px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ink)]"
                                  value={r.status}
                                  disabled={rowBusy || Boolean(r.resumeProfileId)}
                                  onChange={(e) =>
                                    changeStatus(r.$id, e.target.value as CallRequestStatus)
                                  }
                                >
                                  {CALL_REQUEST_STATUSES.filter(s => s !== 'moved_to_marketing').map((s) => (
                                    <option key={s} value={s}>
                                      {STATUS_LABELS[s]}
                                    </option>
                                  ))}
                                </CrmSelect>
                                <span
                                  className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] ${STATUS_BADGE[r.status]}`}
                                >
                                  {STATUS_LABELS[r.status]}
                                </span>
                              </>
                            )}
                          </td>
                          <td className="p-3">
                            {canAssign && !locked ? (
                              <CrmSelect
                                className="flex h-9 w-full rounded-2xl border border-transparent bg-[var(--input)] px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ink)]"
                                value={r.assignedToId ?? ""}
                                disabled={rowBusy}
                                aria-label={"Assign " + r.clientName}
                                onChange={(e) => assign(r, e.target.value)}
                              >
                                <option value="" disabled>Unassigned</option>
                                {r.assignedToId && !owner && <option value={r.assignedToId} disabled>{r.assignedToName || "Assigned"}</option>}
                                {options.filter(o => user?.role !== 'team_lead' || o.role !== 'senior_tl').map((o) => (
                                  <option key={o.$id} value={o.$id}>
                                    {o.$id === user?.$id ? "Me · " : ""}{o.name}{o.role === "senior_tl" ? " · Senior TL" : o.role === "team_lead" ? " · TL" : ""}
                                  </option>
                                ))}
                              </CrmSelect>
                            ) : (
                              <span className="text-sm text-muted-foreground">
                                {r.assignedToName ?? "Unassigned"}
                              </span>
                            )}
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-2">
                              {canAssign && !r.assignedToId && user && ['team_lead', 'senior_tl'].includes(user.role) && (
                                <Button size="sm" variant="outline" disabled={rowBusy} onClick={() => assign(r, user.$id)}>Assign to me</Button>
                              )}
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={rowBusy}
                                onClick={() => setOpenChatId(open ? null : r.$id)}
                              >
                                {open ? "Hide" : `Chat${chat.length ? ` (${chat.length})` : ""}`}
                              </Button>
                              
                              {r.resumeProfileId && r.canOpenProfile === false ? (
                                <span className="text-xs text-muted-foreground">Profile created</span>
                              ) : r.resumeProfileId ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => router.push(`/resume/${r.resumeProfileId}`)}
                                >
                                  Open Profile
                                </Button>
                              ) : r.status === "call_done" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={rowBusy}
                                  onClick={() => createProfile(r.$id)}
                                >
                                  Create Profile
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                        {open && (
                          <tr key={`${r.$id}-chat`} className="border-b last:border-0 border-border">
                            <td colSpan={5} className="bg-muted/20 p-3">
                              <div className="sticky inset-x-3 w-[calc(100cqw-1.5rem)]">
                                <CallRequestChat
                                  requestId={r.$id}
                                  messages={chat}
                                  onPosted={() => void load()}
                                />
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {total > pageSize && <div className="flex items-center justify-end gap-3 text-sm">
        <Button variant="outline" disabled={loading || !page} onClick={() => setPage(page - 1)}>Previous</Button>
        Page {page + 1} of {Math.ceil(total / pageSize)}
        <Button variant="outline" disabled={loading || (page + 1) * pageSize >= total} onClick={() => setPage(page + 1)}>Next</Button>
      </div>}
    </div>
  );
}

export default function CallsPage() {
  return (
    <ProtectedRoute componentKey="call-requests">
      <CallsContent />
    </ProtectedRoute>
  );
}
