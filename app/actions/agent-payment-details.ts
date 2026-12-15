"use server";

import { easternDayBounds } from '@/lib/utils/reporting-period';

import { followupPaymentRecipient, isIndependentFollowup, UNASSIGNED_FOLLOWUP_PROFILE_ID } from '@/lib/utils/followup-payment-attribution';
import { followupsPaymentCategory } from '@/lib/utils/followups-payment-category';
import { getFollowupsPaymentAmount } from "@/lib/utils/followups-payment-amount";
import { listTargetReportContributors } from '@/lib/server/target-report-contributors';
import { paymentsByLead, targetUpfrontAmounts } from '@/lib/utils/target-payment-attribution';
import { getTargetMonthBound } from "@/app/actions/target-month-bounds";

import { Query } from "node-appwrite";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { createAdminClient } from "@/lib/server/appwrite";
import { assertAuthenticatedUserId } from "@/lib/server/current-user";
import { listAllDocuments } from "@/lib/server/appwrite-pagination";
import { isRoleEligibleForComponent } from "@/lib/constants/component-access";
import { getAgentsByTeamLead, getAssignableUsers } from "@/lib/services/user-service";
import type { User } from "@/lib/types";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface AgentPaymentDetail {
  candidateName: string;
  amount: number;
  leadId: string;
  category: "non_upfront" | "registration" | "upfront" | "technical" | "followup" | "bgc" | "other";
}

export interface AgentPaymentDetailsResult {
  agentName: string;
  nonUpfront: AgentPaymentDetail[];
  registrations: AgentPaymentDetail[];
  registrationTotal: number;
  upfront: AgentPaymentDetail[];
  technicalAndFollowups: AgentPaymentDetail[];
  bgc: AgentPaymentDetail[];
  bgcTotal: number;
  other: AgentPaymentDetail[];
  otherTotal: number;
  totalAmount: number;
  upfrontTotal: number;
  technicalAndFollowupsTotal: number;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function monthBounds(monthKey: string): { from: string; to: string } {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new Error("Invalid month. Use YYYY-MM.");
  }
  const [yearStr, monthStr] = monthKey.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    throw new Error("Invalid month. Use YYYY-MM.");
  }
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  };
}

function parseLeadName(leadDoc: Record<string, unknown>): string {
  try {
    const raw = typeof leadDoc.data === "string" ? leadDoc.data : "{}";
    const data = JSON.parse(raw) as Record<string, unknown>;
    const firstName = typeof data.firstName === "string" ? data.firstName.trim() : "";
    const lastName = typeof data.lastName === "string" ? data.lastName.trim() : "";
    const fullName = [firstName, lastName].filter(Boolean).join(" ");
    if (fullName) return fullName;
    if (typeof data.candidateName === "string" && data.candidateName.trim()) return data.candidateName.trim();
    if (typeof data.name === "string" && data.name.trim()) return data.name.trim();
    if (typeof data.email === "string" && data.email.trim()) return data.email.trim();
    return "Unknown";
  } catch {
    return "Unknown";
  }
}

function ensureSalesCrmAccess(user: User): void {
  if (
    user.department === "resume" &&
    user.role !== "admin" &&
    user.role !== "developer" &&
    user.role !== "monitor" &&
    user.role !== "operations"
  ) {
    throw new Error("Resume users cannot access the sales target report.");
  }
}

// ─── Main action ────────────────────────────────────────────────────────────

/**
 * Fetch per-agent payment details (candidate name + amount) for a given
 * agent and month.  Returns data split into "upfront" and "technical & followups".
 *
 * Only Admin/Developer/Monitor/Operations/Team-Lead callers may request
 * another user's data.  Agents may only request their own.
 */
export async function getAgentPaymentDetailsAction(input: {
  actorId: string;
  agentId: string;
  monthKey: string;
}): Promise<AgentPaymentDetailsResult> {
  const { databases } = await createAdminClient();

  if (!/^\d{4}-\d{2}$/.test(input.monthKey)) {
    throw new Error("Invalid month. Use YYYY-MM.");
  }
  await assertAuthenticatedUserId(input.actorId);

  // ── Load actor ────────────────────────────────────────────────────────
  const actorDoc = await databases
    .getDocument(DATABASE_ID, COLLECTIONS.USERS, input.actorId)
    .catch(() => null);
  if (!actorDoc) throw new Error("User not found");
  const actor: User = {
    $id: actorDoc.$id,
    name: actorDoc.name,
    email: actorDoc.email,
    role: actorDoc.role,
    teamLeadId: actorDoc.teamLeadId || null,
    branchIds: actorDoc.branchIds || [],
    branchId: actorDoc.branchId || null,
    department: actorDoc.department === "resume" ? "resume" : "sales",
    $createdAt: actorDoc.$createdAt,
    $updatedAt: actorDoc.$updatedAt,
  };

  if (!isRoleEligibleForComponent("target-report", actor.role)) {
    throw new Error("Not authorized");
  }
  ensureSalesCrmAccess(actor);

  // ── Verify actor can read this agent ──────────────────────────────────
  const isAdminLike =
    actor.role === "admin" ||
    actor.role === "developer" ||
    actor.role === "monitor" ||
    actor.role === "operations";
  const isTl = actor.role === "team_lead";
  if (input.agentId === UNASSIGNED_FOLLOWUP_PROFILE_ID && !isAdminLike) throw new Error('Not authorized');

  if (!isAdminLike && !isTl) {
    // Agent — can only see self
    if (input.agentId !== actor.$id) {
      throw new Error("Not authorized to view this agent's details.");
    }
  } else if (isTl) {
    // TL — can see self + own team
    if (input.agentId !== actor.$id) {
      const agents = await getAgentsByTeamLead(actor.$id, "sales", true);
      const teamIds = new Set([actor.$id, ...agents.map((a) => a.$id)]);
      if (!teamIds.has(input.agentId)) {
        throw new Error("Not authorized to view this agent's details.");
      }
    }
  }
  // Admin-like: no restriction

  // ── Load agent doc for the name ───────────────────────────────────────
  const contributorIds = new Set((await listTargetReportContributors(databases)).map(user => user.$id));
  const agentDoc = await databases
    .getDocument(DATABASE_ID, COLLECTIONS.USERS, input.agentId)
    .catch(() => null);
  const agentName = input.agentId === UNASSIGNED_FOLLOWUP_PROFILE_ID ? "Unassigned manual follow-ups" : agentDoc?.name ?? input.agentId;

  const { from: monthFromIso, to: monthToIso } = monthBounds(input.monthKey);
  const { from: monthStartIso, to: monthEndIso } = easternDayBounds(monthFromIso, monthToIso);

  let leadsAndPaymentsFromIso = monthFromIso;
  let leadsAndPaymentsToIso = monthToIso;
  const monthKeyToUse = input.monthKey;
  const customBounds = await getTargetMonthBound(monthKeyToUse);
  if (customBounds) {
    leadsAndPaymentsFromIso = customBounds.leadsFromIso;
    leadsAndPaymentsToIso = customBounds.leadsToIso;
  }

  const { from: leadsAndPaymentsStartIso, to: leadsAndPaymentsEndIso } = easternDayBounds(leadsAndPaymentsFromIso, leadsAndPaymentsToIso);


  // ── 3.  Followup payments ─────────────────────────────────────────────
  const nonUpfront: AgentPaymentDetail[] = [];
  const registrations: AgentPaymentDetail[] = [];
  const followupDetails: AgentPaymentDetail[] = [];
  const followupDocs = await listAllDocuments<Record<string, unknown>>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.PREVIOUS_FOLLOWUPS_PAYMENTS,
    // Older financial mirrors can have an audit date in a different month.
    // Read their sources across dates; apply the business window below.
    queries: [Query.orderAsc("$id")],
    requireComplete: true,
    pageLimit: 100,
    maxPages: 100,
  });

  // Batch-fetch lead data for non-manual followup payments
  const followupLeadIds = Array.from(new Set(
    followupDocs
      .map((p) => typeof p.leadId === "string" ? p.leadId : "")
      .filter(id => id && !id.startsWith("manual_followup:"))
  ));
  
  const followupLeadById = new Map<string, Record<string, unknown>>();
  if (followupLeadIds.length > 0) {
    const CHUNK = 100;
    for (let i = 0; i < followupLeadIds.length; i += CHUNK) {
      const chunk = followupLeadIds.slice(i, i + CHUNK);
      const ldocs = await listAllDocuments<Record<string, unknown>>({
        databases,
        databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.LEADS,
        queries: [Query.equal("$id", chunk), Query.limit(CHUNK)],
        pageLimit: CHUNK,
        maxPages: 1,
      });
      for (const d of ldocs) followupLeadById.set(d.$id as string, d);
    }
  }

  for (const doc of followupDocs) {
    if (typeof doc.date !== 'string' || doc.date < leadsAndPaymentsFromIso || doc.date > leadsAndPaymentsToIso) continue;
    const leadId = typeof doc.leadId === "string" ? doc.leadId : "";
    const amount = getFollowupsPaymentAmount(doc);
    if (amount === 0) continue;

    const lead = followupLeadById.get(leadId);
    const targetAgentId = followupPaymentRecipient(doc, lead) || (isIndependentFollowup(leadId) ? UNASSIGNED_FOLLOWUP_PROFILE_ID : "");
    const candidateName = typeof doc.candidateName === "string" && doc.candidateName.trim()
      ? doc.candidateName.trim() : lead ? parseLeadName(lead) : "Unknown";
    if (!targetAgentId) continue;
    if (targetAgentId !== input.agentId) continue;

    if (doc.status === 'registration' && amount > 0) {
      registrations.push({ candidateName, amount, leadId, category: 'registration' });
      continue;
    }
    followupDetails.push({
      candidateName,
      amount,
      leadId,
      category: followupsPaymentCategory(leadId),
    });
  }

  // ── 1.  Upfront client payments ───────────────────────────────────────
  // We need leads owned by / assigned to this agent, then their client
  // payments with updates falling in the month window.
  const upfrontDetails: AgentPaymentDetail[] = [];

  // Fetch client_payments updated in the month window
  const clientPayments = await listAllDocuments<Record<string, unknown>>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.CLIENT_PAYMENTS,
    requireComplete: true,
    queries: [
      Query.orderAsc("$id"),
    ],
    pageLimit: 100,
    maxPages: 200,
  });

  // Collect lead IDs to batch-fetch
  const cpLeadIds = Array.from(new Set(clientPayments.map((p) => p.leadId as string).filter(Boolean)));
  const cpLeadById = new Map<string, Record<string, unknown>>();
  if (cpLeadIds.length > 0) {
    const CHUNK = 100;
    for (let i = 0; i < cpLeadIds.length; i += CHUNK) {
      const chunk = cpLeadIds.slice(i, i + CHUNK);
      const docs = await listAllDocuments<Record<string, unknown>>({
        databases,
        databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.LEADS,
        queries: [Query.equal("$id", chunk), Query.limit(CHUNK)],
        pageLimit: CHUNK,
        maxPages: 1,
      });
      for (const d of docs) cpLeadById.set(d.$id as string, d);
    }
  }

  const receiptsByLead = paymentsByLead(followupDocs);
  for (const cp of clientPayments) {
    const leadId = cp.leadId as string;
    const lead = cpLeadById.get(leadId) ?? {};

    const amounts = targetUpfrontAmounts({ payment: cp, lead,
      onNonUpfront(agentId) {
        if (agentId === input.agentId) nonUpfront.push({ candidateName: parseLeadName(lead), amount: 0, leadId, category: 'non_upfront' });
      },
      onRegistration(agentId, amount) {
        if (agentId !== input.agentId) return;
        registrations.push({ candidateName: parseLeadName(lead), amount, leadId, category: 'registration' });
      },
      from: leadsAndPaymentsFromIso, to: leadsAndPaymentsToIso, contributorIds,
      followups: receiptsByLead.get(leadId) ?? [] });
    const totalForLead = amounts.get(input.agentId) ?? 0;
    if (totalForLead !== 0) {
      upfrontDetails.push({ candidateName: parseLeadName(lead), amount: totalForLead, leadId, category: 'upfront' });
    }
  }

  // ── 2.  Technical payments ────────────────────────────────────────────
  const techDetails: AgentPaymentDetail[] = [];
  const techPayments = await listAllDocuments<Record<string, unknown>>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.TECHNICAL_PAYMENTS,
    queries: [
      Query.equal("userId", input.agentId),
      Query.greaterThanEqual("createdAt", leadsAndPaymentsStartIso),
      Query.lessThanEqual("createdAt", leadsAndPaymentsEndIso),
    ],
    pageLimit: 100,
    maxPages: 100,
  });

  // Batch-fetch lead data for tech payments
  const techLeadIds = Array.from(new Set(techPayments.map((p) => p.leadId as string).filter(Boolean)));
  const techLeadById = new Map<string, Record<string, unknown>>();
  if (techLeadIds.length > 0) {
    const CHUNK = 100;
    for (let i = 0; i < techLeadIds.length; i += CHUNK) {
      const chunk = techLeadIds.slice(i, i + CHUNK);
      const docs = await listAllDocuments<Record<string, unknown>>({
        databases,
        databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.LEADS,
        queries: [Query.equal("$id", chunk), Query.limit(CHUNK)],
        pageLimit: CHUNK,
        maxPages: 1,
      });
      for (const d of docs) techLeadById.set(d.$id as string, d);
    }
  }

  for (const tp of techPayments) {
    const amount = Number(tp.amount) || 0;
    if (amount <= 0) continue;
    const leadId = tp.leadId as string;
    const lead = techLeadById.get(leadId);
    techDetails.push({
      candidateName: lead ? parseLeadName(lead) : "Unknown",
      amount,
      leadId: leadId || "",
      category: "technical",
    });
  }

  // ── Assemble result ───────────────────────────────────────────────────
  const other = followupDetails.filter(detail => detail.category === "other");
  const otherTotal = other.reduce((sum, detail) => sum + detail.amount, 0);
  const bgc = followupDetails.filter(detail => detail.category === "bgc");
  const bgcTotal = bgc.reduce((sum, detail) => sum + detail.amount, 0);
  const technicalAndFollowups = [...techDetails, ...followupDetails.filter(detail => detail.category === "followup")];
  const registrationTotal = registrations.reduce((sum, item) => sum + item.amount, 0);
  const upfrontTotal = upfrontDetails.reduce((s, d) => s + d.amount, 0);
  const technicalAndFollowupsTotal = technicalAndFollowups.reduce((s, d) => s + d.amount, 0);

  return {
    agentName,
    nonUpfront,
    registrations,
    registrationTotal,
    upfront: upfrontDetails,
    technicalAndFollowups,
    bgc,
    bgcTotal,
    other,
    otherTotal,
    totalAmount: upfrontTotal + technicalAndFollowupsTotal + bgcTotal + otherTotal,
    upfrontTotal,
    technicalAndFollowupsTotal,
  };
}
