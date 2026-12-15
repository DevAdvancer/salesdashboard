"use server";

import { easternDayBounds } from '@/lib/utils/reporting-period';

import { followupPaymentRecipient, isIndependentFollowup } from '@/lib/utils/followup-payment-attribution';
import { followupsPaymentCategory } from '@/lib/utils/followups-payment-category';
import { getFollowupsPaymentAmount } from "@/lib/utils/followups-payment-amount";
import { getTargetMonthBound } from "@/app/actions/target-month-bounds";

import { Query } from "node-appwrite";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { createAdminClient } from "@/lib/server/appwrite";
import { assertAuthenticatedUserId } from "@/lib/server/current-user";
import { listAllDocuments } from "@/lib/server/appwrite-pagination";
import { isRoleEligibleForComponent } from "@/lib/constants/component-access";
import {
  buildTargetReport,
  type LeadPaymentSnapshot,
  type TargetReportResult,
} from "@/lib/utils/monthly-target-report";
import type { ClientPaymentPlan, ClientPaymentUpdate, Lead, User } from "@/lib/types";
import { getAgentsByTeamLead, getAssignableUsers, getUserByIdOrNull } from "@/lib/services/user-service";
import { listMonthlyTargetsWithAssignmentsAction } from "@/app/actions/monthly-targets";
import { getTechnicalPaymentTotalsByUserAction } from "@/app/actions/technical-payments";
import { getCurrentEasternIsoDate } from "@/lib/utils/eastern-date";
import { computeAgentStatsForDate } from "@/lib/server/stats-aggregator";
import { listTargetReportContributors } from '@/lib/server/target-report-contributors';
import { targetClosureCounter } from "@/lib/server/target-report-closures";
import { targetReportBranchOwners } from '@/lib/server/target-report-branch-owners';
import { targetReportBranchSplits } from '@/lib/utils/target-report-branch-splits';
import { paymentsByLead, targetUpfrontAmounts } from '@/lib/utils/target-payment-attribution';

type LeadDoc = Record<string, unknown>;
type UserDoc = Record<string, unknown>;

/**
 * Refuse resume-department users from reading the sales target report.
 * Mirrors `ensureSalesCrmAccess` in app/actions/weekly-report.ts so
 * both reports enforce the same rule: admin/developer/monitor/operations
 * may read either, but a regular TL / agent / lead_generation in the
 * resume department cannot reach sales data.
 */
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

// ─── Helpers (mirrored from app/actions/client-payments.ts) ──────────────

function parseJsonOr<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/**
 * Returns the per-month start / end ISO date strings (inclusive) for
 * a YYYY-MM monthKey, computed in UTC.
 */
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
  // Use the first of the next month, minus 1ms, as the inclusive end.
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  };
}

// ─── Read action ────────────────────────────────────────────────────────

/**
 * Build the full target-report payload for the calling actor.
 *
 * Steps:
 *   1. Resolve the readable agent set (admin: every agent/lead_generation,
 *      TL: self + their agents, agent: self only).
 *   2. Fetch every lead owned by those agents.
 *   3. Fetch the corresponding client_payments and compute the paid
 *      amount per lead (sum of `updates[].amount`, fallback to
 *      `paymentPlan.upfrontAmount`).
 *   4. Fetch the monthly_targets for the month + the matching
 *      monthly_target_assignments.
 *   5. Hand everything to `buildTargetReport` for the pure calculation.
 */
export async function getTargetReportAction(input: {
  actorId: string;
  monthKey: string;
}): Promise<{ result: TargetReportResult; monthLabel: string }> {
  const { databases } = await createAdminClient();

  if (!/^\d{4}-\d{2}$/.test(input.monthKey)) {
    throw new Error("Invalid month. Use YYYY-MM.");
  }
  await assertAuthenticatedUserId(input.actorId);
  const userDoc = await databases
    .getDocument(DATABASE_ID, COLLECTIONS.USERS, input.actorId)
    .catch(() => null);
  if (!userDoc) throw new Error("User not found");
  const actor: User = {
    $id: userDoc.$id,
    name: userDoc.name,
    email: userDoc.email,
    role: userDoc.role,
    teamLeadId: userDoc.teamLeadId || null,
    branchIds: userDoc.branchIds || [],
    primaryBranchId: userDoc.primaryBranchId || null,
    branchId: userDoc.branchId || null,
    // Default to "sales" when the user doc doesn't carry a department —
    // matches `normalizeDepartment` in lib/services/user-service.ts so
    // the access guard below treats un-set departments as sales.
    department: userDoc.department === "resume" ? "resume" : "sales",
    $createdAt: userDoc.$createdAt,
    $updatedAt: userDoc.$updatedAt,
  };

  if (!isRoleEligibleForComponent("target-report", actor.role)) {
    throw new Error("Not authorized");
  }

  // The Target Report is sales-only. A resume-department user with an
  // eligible role still cannot reach this code path — same rule the
  // Weekly Report enforces in `ensureSalesCrmAccess`.
  ensureSalesCrmAccess(actor);
  const contributors = await listTargetReportContributors(databases);
  const contributorIds = new Set(contributors.map(user => user.$id));

  // 1. Targets + assignments.
  const { targets, assignmentsByTargetId } = await listMonthlyTargetsWithAssignmentsAction({
    actorId: actor.$id,
    monthKey: input.monthKey,
  });

  // 2. Readable agent set (sales-only).
  let readableAgentIds: string[];
  if (actor.role === "agent" || actor.role === "lead_generation") {
    readableAgentIds = [actor.$id];
  } else if (actor.role === "team_lead") {
    // Sales-only — getAgentsByTeamLead with "sales" scope drops any
    // resume agent in the TL's team from the report.
    const agents = await getAgentsByTeamLead(actor.$id, "sales", true);
    const target = targets.find(t => t.teamLeadId === actor.$id);
    const assignedIds = target ? (assignmentsByTargetId[target.$id]?.map(a => a.agentId) || []) : [];
    readableAgentIds = Array.from(new Set([actor.$id, ...agents.map((a) => a.$id), ...assignedIds]));
  } else {
    // Admin-like: scope to sales so the team table never surfaces
    // resume TLs / agents.
    const all = await getAssignableUsers(actor.role, actor.branchIds ?? [], actor.$id, "sales", true);
    const assignedIds = Object.values(assignmentsByTargetId).flatMap(list => list.map(a => a.agentId));
    readableAgentIds = Array.from(new Set([
      ...all.map((u) => u.$id),
      ...contributors.map(user => user.$id),
      ...assignedIds
    ]));
  }

  // 2. Fetch daily stats for the agents (only for leads/referrals/NI counts)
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

  const todayIso = getCurrentEasternIsoDate();

  const agentStatsByUserId: Record<string, {
    achieved: number;
    leadCount: number;
    referralExcludedCount: number;
    notInterestedCount: number;
  }> = {};

  const CHUNK = 100;
  for (let i = 0; i < readableAgentIds.length; i += CHUNK) {
    const chunk = readableAgentIds.slice(i, i + CHUNK);
    const docs = await listAllDocuments<any>({
      databases,
      databaseId: DATABASE_ID,
      collectionId: COLLECTIONS.AGENT_DAILY_STATS,
      queries: [
        Query.equal("agentId", chunk),
        Query.greaterThanEqual("dateKey", leadsAndPaymentsFromIso),
        Query.lessThanEqual(
          "dateKey",
          leadsAndPaymentsToIso >= todayIso ? (() => {
            const d = new Date(todayIso);
            d.setUTCDate(d.getUTCDate() - 1);
            return d.toISOString().slice(0, 10);
          })() : leadsAndPaymentsToIso
        ),
        Query.orderAsc("$id"),
      ],
      pageLimit: 100,
      maxPages: 200,
    });
    for (const doc of docs) {
      if (!agentStatsByUserId[doc.agentId]) {
        agentStatsByUserId[doc.agentId] = {
          achieved: 0,
          leadCount: 0,
          referralExcludedCount: 0,
          notInterestedCount: 0,
        };
      }
      agentStatsByUserId[doc.agentId].leadCount += doc.leadsGenerated || 0;
      agentStatsByUserId[doc.agentId].referralExcludedCount += doc.referralsGenerated || 0;
      agentStatsByUserId[doc.agentId].notInterestedCount += doc.notInterestedMarked || 0;
    }
  }

  if (leadsAndPaymentsFromIso <= todayIso && leadsAndPaymentsToIso >= todayIso) {
    const todayStats = await computeAgentStatsForDate(todayIso);
    for (const doc of todayStats) {
      if (readableAgentIds.includes(doc.agentId)) {
        if (!agentStatsByUserId[doc.agentId]) {
          agentStatsByUserId[doc.agentId] = {
            achieved: 0,
            leadCount: 0,
            referralExcludedCount: 0,
            notInterestedCount: 0,
          };
        }
        agentStatsByUserId[doc.agentId].leadCount += doc.leadsGenerated || 0;
        agentStatsByUserId[doc.agentId].referralExcludedCount += doc.referralsGenerated || 0;
        agentStatsByUserId[doc.agentId].notInterestedCount += doc.notInterestedMarked || 0;
      }
    }
  }

  // 4c. Followup payments in the month window.
  let unassignedFollowupsAmount = 0;
  const followupsByAgentId: Record<string, number> = {};
  const bgcByAgentId: Record<string, number> = {};
  const otherByAgentId: Record<string, number> = {};
  const readableSet = new Set(readableAgentIds);
  const { closuresByUserId, recordClosure } = targetClosureCounter(readableSet);
  
  const docs = await listAllDocuments<Record<string, unknown>>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.PREVIOUS_FOLLOWUPS_PAYMENTS,
    // Older financial mirrors can have an audit date in a different month.
    // Read their sources across dates; apply the business window below.
    queries: [Query.orderAsc("$id")],
    requireComplete: true,
    maxPages: 100,
  });

  // Collect lead IDs for non-manual followups
  const followupLeadIds = Array.from(new Set(
    docs
      .map(d => typeof d.leadId === "string" ? d.leadId : "")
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

  for (const doc of docs) {
    if (typeof doc.date !== 'string' || doc.date < leadsAndPaymentsFromIso || doc.date > leadsAndPaymentsToIso) continue;
    const leadId = typeof doc.leadId === "string" ? doc.leadId : "";
    const amount = getFollowupsPaymentAmount(doc);
    if (amount === 0) continue;

    const targetAgentId = followupPaymentRecipient(doc, followupLeadById.get(leadId));
    if (doc.status === 'registration') {
      if (amount > 0) recordClosure(targetAgentId);
      continue;
    }
    if (!targetAgentId && isIndependentFollowup(leadId)) { unassignedFollowupsAmount += amount; continue; }
    if (!targetAgentId || !readableSet.has(targetAgentId)) continue;
    
    followupsByAgentId[targetAgentId] = (followupsByAgentId[targetAgentId] ?? 0) + amount;
    if (followupsPaymentCategory(leadId) === 'other') {
      otherByAgentId[targetAgentId] = (otherByAgentId[targetAgentId] ?? 0) + amount;
    }
    if (followupsPaymentCategory(leadId) === 'bgc') {
      bgcByAgentId[targetAgentId] = (bgcByAgentId[targetAgentId] ?? 0) + amount;
    }
  }





  // 4a. Dynamically calculate Upfront Client Payments for the month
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

  const cpLeadIds = Array.from(new Set(clientPayments.map((p) => typeof p.leadId === "string" ? p.leadId : "").filter(Boolean)));
  const cpLeadById = new Map<string, Record<string, unknown>>();
  if (cpLeadIds.length > 0) {
    for (let i = 0; i < cpLeadIds.length; i += CHUNK) {
      const chunk = cpLeadIds.slice(i, i + CHUNK);
      const ldocs = await listAllDocuments<Record<string, unknown>>({
        databases,
        databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.LEADS,
        queries: [Query.equal("$id", chunk), Query.limit(CHUNK)],
        pageLimit: CHUNK,
        maxPages: 1,
      });
      for (const d of ldocs) cpLeadById.set(d.$id as string, d);
    }
  }

  const receiptsByLead = paymentsByLead(docs);
  for (const cp of clientPayments) {
    const leadId = cp.leadId as string;
    const lead = cpLeadById.get(leadId) ?? {};

    const agentTotals = targetUpfrontAmounts({ payment: cp, lead, onRegistration: recordClosure, onNonUpfront: recordClosure,
      from: leadsAndPaymentsFromIso, to: leadsAndPaymentsToIso, contributorIds, followups: receiptsByLead.get(leadId) ?? [] });
    for (const [agentId, amount] of agentTotals) {
      if (amount !== 0 && readableSet.has(agentId)) {
        agentStatsByUserId[agentId] ??= { achieved: 0, leadCount: 0, referralExcludedCount: 0, notInterestedCount: 0 };
        agentStatsByUserId[agentId].achieved += amount;
      }
    }
  }

  // 4b. Technical payments in the month window.
  const technicalPaymentsByAgentId = await getTechnicalPaymentTotalsByUserAction({
    actorId: actor.$id,
    dateFrom: leadsAndPaymentsStartIso,
    dateTo: leadsAndPaymentsEndIso,
  });

  for (const [agentId, amount] of Object.entries(technicalPaymentsByAgentId)) {
    if (readableAgentIds.includes(agentId)) {
      if (!agentStatsByUserId[agentId]) {
        agentStatsByUserId[agentId] = { achieved: 0, leadCount: 0, referralExcludedCount: 0, notInterestedCount: 0 };
      }
      agentStatsByUserId[agentId].achieved += amount;
    }
  }

    // 5. Build users map for the agent set so the report can show names.
  const usersByAgentId = new Map<string, User>();
  if (actor.role === "agent" || actor.role === "lead_generation") {
    usersByAgentId.set(actor.$id, actor);
  } else {
    // Admin or Team Lead: load every readable user doc. `readableAgentIds` was
    // already filtered to sales by the helper above, and may include historic 
    // assignments, so we query them all from the database.
    for (let i = 0; i < readableAgentIds.length; i += CHUNK) {
      const chunk = readableAgentIds.slice(i, i + CHUNK);
      const docs = await listAllDocuments<UserDoc>({
        databases,
        databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.USERS,
        queries: [Query.equal("$id", chunk), Query.select(["$id", "name", "email", "role", "department", "teamLeadId", "branchIds", "branchId", "primaryBranchId"]), Query.limit(CHUNK)],
        pageLimit: CHUNK,
        maxPages: 50,
      });
      for (const d of docs) {
        usersByAgentId.set(String(d.$id), {
          $id: String(d.$id),
          name: String(d.name ?? ""),
          email: String(d.email ?? ""),
          role: d.role as User["role"],
          teamLeadId: typeof d.teamLeadId === "string" ? d.teamLeadId : null,
          branchIds: Array.isArray(d.branchIds) ? (d.branchIds as string[]) : [],
          primaryBranchId: typeof d.primaryBranchId === 'string' ? d.primaryBranchId : null,
          branchId: typeof d.branchId === "string" ? d.branchId : null,
          department: d.department === "sales" || d.department === "resume" ? d.department : "sales",
          $createdAt: String(d.$createdAt ?? ""),
          $updatedAt: String(d.$updatedAt ?? ""),
        });
      }
    }
  }

  const branchesResponse = await databases.listDocuments(DATABASE_ID, COLLECTIONS.BRANCHES, [
    Query.select(["$id", "name"]),
    Query.limit(100),
  ]);
  const branchMap = new Map<string, string>();
  (branchesResponse.documents as any[]).forEach((b) => branchMap.set(b.$id, b.name));

  const result = buildTargetReport({
    closuresByUserId,
    monthKey: input.monthKey,
    targets,
    assignmentsByTargetId,
    usersByAgentId,
    agentStatsByUserId,
    followupsByAgentId,
    bgcByAgentId,
    otherByAgentId,
    unassignedFollowupsAmount: ['admin', 'developer', 'monitor', 'operations'].includes(actor.role) ? unassignedFollowupsAmount : 0,
    technicalPaymentsByAgentId,
    branchMap,
  });

  const branchLeads = new Map([...followupLeadById, ...cpLeadById]);
  const branchOwners = await targetReportBranchOwners(databases, usersByAgentId, branchLeads, clientPayments);
  result.branchSplits = targetReportBranchSplits({ result, users: branchOwners, branches: branchMap,
    payments: clientPayments, leads: branchLeads, followups: docs,
    contributorIds, from: leadsAndPaymentsFromIso, to: leadsAndPaymentsToIso });

  const from = leadsAndPaymentsFromIso, to = leadsAndPaymentsToIso;
  return {
    result,
    monthLabel: `${input.monthKey} (${from} → ${to})`,
  };
}
