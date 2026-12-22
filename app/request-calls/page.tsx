"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PhoneCall } from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableSkeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/contexts/auth-context";
import { useLeadsQuery } from "@/lib/queries/leads/use-leads-query";
import { isVisibleClientLead } from "@/lib/utils/client-history";
import { REQUIRED_DOCUMENTS } from "@/lib/constants/call-request-documents";
import { useRealtimeCollection } from "@/lib/hooks/use-realtime-collection";
import { COLLECTIONS } from "@/lib/appwrite";
import type {
  CallRequest,
  CallRequestChatMessage,
  CallRequestStatus,
  Lead,
  LeadData,
} from "@/lib/types";
import {
  createCallRequestAction,
  listMyCallRequestsAction,
} from "@/app/actions/call-requests";
import { CallRequestChat } from "@/components/call-request-chat";

const STATUS_LABELS: Record<CallRequestStatus, string> = {
  not_called: "Not called",
  pending_documents: "Pending Documents",
  call_done: "Call done",
  moved_to_marketing: "Moved to Marketing",
};

function parseChat(raw: string | null | undefined): CallRequestChatMessage[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CallRequestChatMessage[]) : [];
  } catch {
    return [];
  }
}

function leadName(lead: Lead): string {
  let data: LeadData = {};
  try {
    data = JSON.parse(lead.data);
  } catch {
    data = {};
  }
  const first = typeof data.firstName === "string" ? data.firstName : "";
  const last = typeof data.lastName === "string" ? data.lastName : "";
  const full = `${first} ${last}`.trim();
  return full || (typeof data.email === "string" ? data.email : "Client");
}

function RequestCallsContent() {
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [myRequests, setMyRequests] = useState<CallRequest[]>([]);
  const [dialogLead, setDialogLead] = useState<Lead | null>(null);
  const [confirmed, setConfirmed] = useState<Partial<Record<string, 'collected' | 'not_applicable'>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openChatId, setOpenChatId] = useState<string | null>(null);
  const [appliedSearch, setAppliedSearch] = useState("");
  const clientsQuery = useLeadsQuery({
    userId: user?.$id ?? "",
    role: user?.role ?? "agent",
    branchIds: user?.branchIds,
    filters: { 
      isClosed: true,
      searchQuery: appliedSearch,
    },
    page: 1,
    pageSize: 10,
  });

  const clients = useMemo(() => {
    const list = clientsQuery.data?.leads.filter(isVisibleClientLead) ?? [];
    return list;
  }, [clientsQuery.data]);

  const requestByLeadId = useMemo(() => {
    const map = new Map<string, CallRequest>();
    myRequests.forEach((r) => {
      if (!map.has(r.leadId)) map.set(r.leadId, r);
    });
    return map;
  }, [myRequests]);

  const loadMyRequests = useCallback(async () => {
    try {
      const list = await listMyCallRequestsAction();
      setMyRequests(list);
    } catch (e) {
      console.error("Failed to load call requests", e);
    }
  }, []);

  useEffect(() => {
    void loadMyRequests();
  }, [loadMyRequests]);

  useRealtimeCollection(COLLECTIONS.CALL_REQUESTS, () => {
    void loadMyRequests();
  });

  const openDialog = (lead: Lead) => {
    setDialogLead(lead);
    setConfirmed({});
    setError(null);
  };

  const completedCount = REQUIRED_DOCUMENTS.filter(d => confirmed[d.key] === 'collected' || (d.allowNotApplicable && confirmed[d.key] === 'not_applicable')).length;
  const allConfirmed = completedCount === REQUIRED_DOCUMENTS.length;

  const submit = async () => {
    if (!dialogLead || !allConfirmed || submitting) return;
    try {
      setSubmitting(true);
      setError(null);
      await createCallRequestAction({
        leadId: dialogLead.$id,
        clientName: leadName(dialogLead),
        documentsChecklist: REQUIRED_DOCUMENTS.map((d) => ({
          key: d.key,
          label: d.label,
          confirmed: confirmed[d.key] === 'collected',
          ...(confirmed[d.key] === 'not_applicable' && { notApplicable: true }),
        })),
      });
      setDialogLead(null);
      await loadMyRequests();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to create request.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="container mx-auto space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold mb-1">Request Calls</h1>
        <p className="text-muted-foreground">
          Ask the Resume team to call one of your clients. All required documents
          must be collected before a request can be sent.
        </p>
      </div>

      {/* Client list */}
      <Card className="p-4">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-4">
          <h2 className="text-lg font-semibold">My Clients</h2>
          <div className="sm:w-72 flex gap-2">
            <div className="flex-1">
              <Label htmlFor="clientSearch">Search</Label>
              <Input
                id="clientSearch"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name..."
              />
            </div>
            <div className="flex items-end">
              <Button onClick={() => setAppliedSearch(search)}>Search</Button>
            </div>
          </div>
        </div>

        {clientsQuery.isLoading ? (
          <TableSkeleton rows={5} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px]">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left p-3 font-semibold">Client</th>
                  <th className="text-left p-3 font-semibold">Status</th>
                  <th className="text-left p-3 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {clients.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="text-center py-8 text-muted-foreground">
                      No clients found.
                    </td>
                  </tr>
                ) : (
                  clients.slice(0, 50).map((lead: Lead) => {
                    const existing = requestByLeadId.get(lead.$id);
                    return (
                      <tr key={lead.$id} className="border-b last:border-0 border-border">
                        <td className="p-3">{leadName(lead)}</td>
                        <td className="p-3 text-sm text-muted-foreground">
                          {existing ? STATUS_LABELS[existing.status] : "—"}
                        </td>
                        <td className="p-3">
                          <Button
                            type="button"
                            size="sm"
                            variant={existing ? "outline" : "default"}
                            onClick={() => openDialog(lead)}
                          >
                            <PhoneCall className="h-4 w-4 mr-1" />
                            {existing ? "Request again" : "Request Call"}
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Checklist dialog */}
      {dialogLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card role="dialog" aria-modal="true" aria-labelledby="call-checklist-title" className="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col gap-4 p-5">
            <div>
              <h3 id="call-checklist-title" className="text-lg font-semibold">Required documents</h3>
              <p className="text-sm text-muted-foreground">
                Complete the document checklist for{" "}
                <span className="font-medium">{leadName(dialogLead)}</span> before
                sending this request to the Resume team.
              </p>
            </div>

            {error && (
              <div className="p-2 border border-red-200 bg-red-50 rounded-md text-xs text-red-700">
                {error}
              </div>
            )}

            <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain px-1 py-1">
              {REQUIRED_DOCUMENTS.map(doc => (
                <div key={doc.key} className="rounded-lg border border-border p-2.5 text-sm">
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <input
                      type="checkbox"
                      className="mt-0.5 shrink-0"
                      checked={confirmed[doc.key] === 'collected'}
                      disabled={submitting}
                      onChange={e => {
                        const checked = e.currentTarget.checked;
                        setConfirmed(previous => ({ ...previous, [doc.key]: checked ? 'collected' : undefined }));
                      }}
                    />
                    {doc.label}
                  </label>
                  {doc.allowNotApplicable && (
                    <label className="mt-2 flex cursor-pointer items-center gap-2.5 text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={confirmed[doc.key] === 'not_applicable'}
                        disabled={submitting}
                        onChange={e => {
                          const checked = e.currentTarget.checked;
                          setConfirmed(previous => ({ ...previous, [doc.key]: checked ? 'not_applicable' : undefined }));
                        }}
                      />
                      Previous employment letters are not applicable
                    </label>
                  )}
                </div>
              ))}
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-sm font-medium text-muted-foreground">
                {completedCount} of {REQUIRED_DOCUMENTS.length} documents checked
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDialogLead(null)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={submit}
                  disabled={!allConfirmed || submitting}
                >
                  {submitting ? "Sending..." : "Send request"}
                </Button>
              </div>
            </div>
            {!allConfirmed && (
              <p className="text-[11px] text-muted-foreground text-right">
                Complete all checklist items to send the request.
              </p>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

export default function RequestCallsPage() {
  return (
    <ProtectedRoute componentKey="request-calls">
      <RequestCallsContent />
    </ProtectedRoute>
  );
}
