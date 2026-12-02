import type { Lead, MonthlyTarget, MonthlyTargetAssignment, MonthlyTargetMetric, User } from "@/lib/types";
import { getPrimaryBranchId } from '@/lib/utils/user-branches';
import { UNASSIGNED_FOLLOWUP_PROFILE_ID } from '@/lib/utils/followup-payment-attribution';

/**
 * Pure helpers that compute the per-agent and per-TL rows shown on the
 * Target-Report page. No I/O — the caller fetches leads, payments,
 * targets, and assignments, then hands them in.
 *
 * Financial amounts are computed from dated payment history by the caller.
 * Lead activity counts remain separate. Followups (including independent BGC and Other)
 * are added once to the credited profile; bgcAmount is a breakdown of achieved.
 */

export interface TargetReportAgentRow {
  userId: string;
  userName: string;
  /** 0 when the TL has not yet entered a per-agent target. */
  target: number;
  closures?: number;
  /** Sum of money received from non-referral leads owned by this user, in window. */
  achieved: number;
  /** BGC is included in achieved; exposed separately for the profile breakdown. */
  bgcAmount?: number;
  /** Other is included in achieved and shown separately in the breakdown. */
  otherAmount?: number;
  followupsAmount?: number;
  /** Achievement in the selected unit divided by the target. Null when no target has been set. */
  percent: number | null;
  leadCount: number;
  referralExcludedCount: number;
  /**
   * How many leads owned by this user were marked "Not Interested" in
   * the selected month. Counts active events from `not_interested_leads`
   * — events whose `previousAssignedToId` or `previousOwnerId` resolves
   * to this agent and whose `markedAt` falls in the month window.
   */
  notInterestedCount: number;
  branchName?: string;
  branches?: { id: string; name: string; primary: boolean }[];
}

export interface TargetReportTlRow {
  teamLeadId: string;
  teamLeadName: string;
  metric?: MonthlyTargetMetric;
  target: number;
  closures?: number;
  achieved: number;
  percent: number | null;
  agents: TargetReportAgentRow[];
  /** True when the team total was set by the admin but no per-agent
   *  assignments exist yet — the UI uses this to prompt the TL. */
  needsSplit: boolean;
  kind?: 'team' | 'contributor';
}

export interface TargetReportTotals {
  target: number;
  achieved: number;
  percent: number | null;
  agentCount: number;
  closureProgress?: { target: number; achieved: number; percent: number | null };
}

export interface TargetReportResult {
  branchSplits?: { branchId: string; branchName: string; amount: number }[];
  rows: TargetReportTlRow[];
  totals: TargetReportTotals;
  unresolvedAgentIds: string[];
}

/** Report entries show only the primary branch; other memberships stay on the user. */
export function targetReportBranchEntries(agents: TargetReportAgentRow[]) {
  return agents.flatMap(agent => agent.branches?.length
    ? agent.branches.filter(branch => branch.primary).map(branch => ({ agent, branchName: branch.name, primary: true, branchId: branch.id }))
    : [{ agent, branchName: agent.branchName || '', primary: true, branchId: '' }])
    .sort((a, b) => a.branchName.localeCompare(b.branchName) || b.agent.achieved - a.agent.achieved ||
      a.agent.userName.localeCompare(b.agent.userName));
}

export interface LeadPaymentSnapshot {
  /** Sum of every update's amount. Null when no update carried an amount. */
  totalPaid: number | null;
  /** Payment plan upfront amount — used as a fallback when totalPaid is null. */
  upfrontAmount: number;
}

export interface LeadSnapshot {
  $id: string;
  ownerId: string;
  /** ISO date or YYYY-MM-DD. Used to filter by month. */
  closedAt: string | null;
  createdAt: string | null;
  source: string;
}

function isReferralSource(source: unknown): boolean {
  if (typeof source !== "string") return false;
  const normalized = source.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized === "referral";
}

function toMonthKey(iso: string | null | undefined): string | null {
  if (typeof iso !== "string") return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 7);
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 7);
}

function resolvePaidAmount(snapshot: LeadPaymentSnapshot | undefined): number {
  if (!snapshot) return 0;
  if (snapshot.totalPaid !== null && Number.isFinite(snapshot.totalPaid)) {
    return Math.max(0, snapshot.totalPaid);
  }
  if (typeof snapshot.upfrontAmount === "number" && Number.isFinite(snapshot.upfrontAmount)) {
    return Math.max(0, snapshot.upfrontAmount);
  }
  return 0;
}

function toPercent(numerator: number, denominator: number): number | null {
  if (!(denominator > 0)) return null;
  return Math.max(0, numerator / denominator);
}

function toLeadSnapshot(lead: Lead): LeadSnapshot {
  let source = "";
  try {
    const parsed = lead.data ? JSON.parse(lead.data) : {};
    if (parsed && typeof parsed === "object") {
      const rawSource = (parsed as { source?: unknown }).source;
      const rawSourceName = (parsed as { sourceName?: unknown }).sourceName;
      source =
        typeof rawSource === "string"
          ? rawSource
          : typeof rawSourceName === "string"
            ? rawSourceName
            : "";
    }
  } catch {
    source = "";
  }
  return {
    $id: lead.$id,
    ownerId: typeof lead.ownerId === "string" ? lead.ownerId : "",
    closedAt: typeof lead.closedAt === "string" ? lead.closedAt : null,
    createdAt:
      typeof lead.$createdAt === "string"
        ? lead.$createdAt
        : null,
    source,
  };
}

/**
 * Build the report. `monthKey` is "YYYY-MM".
 *
 * `usersByAgentId` must contain every agent the actor can read. The
 * function silently drops payment data for agents not in the map — the
 * caller is responsible for restricting the read scope.
 */
export function buildTargetReport(input: {
  monthKey: string;
  targets: MonthlyTarget[];
  assignmentsByTargetId: Record<string, MonthlyTargetAssignment[]>;
  usersByAgentId: Map<string, User>;
  agentStatsByUserId: Record<string, {
    achieved: number;
    leadCount: number;
    referralExcludedCount: number;
    notInterestedCount: number;
  }>;
  /**
   * Optional. Sum of followup payments collected by each agent in the selected month.
   */
  followupsByAgentId?: Record<string, number>;
  bgcByAgentId?: Record<string, number>;
  otherByAgentId?: Record<string, number>;
  /** Only leadership callers may supply unattributed independent payments. */
  unassignedFollowupsAmount?: number;
  /**
   * Optional. Sum of technical payments collected by each agent in the selected month.
   */
  technicalPaymentsByAgentId?: Record<string, number>;
  branchMap?: Map<string, string>;
  closuresByUserId?: Record<string, number>;
}): TargetReportResult {
  const { targets, assignmentsByTargetId, usersByAgentId, agentStatsByUserId } = input;
  const followupsByAgentId = input.followupsByAgentId ?? {};
  const technicalPaymentsByAgentId = input.technicalPaymentsByAgentId ?? {};

  // No longer looping over leads; using agentStatsByUserId directly.

  // Build per-TL rows.
  const rows: TargetReportTlRow[] = [];
  const resolvedAgentIds = new Set<string>();

  for (const target of targets) {
    const metric = target.metric ?? "amount";
    const assignments = assignmentsByTargetId[target.$id] ?? [];
    const needsNewSplit = Boolean(target.assignmentGroupId) && assignments.length === 0 && target.totalAmount > 0;
    const assignmentsByAgent = new Map<string, MonthlyTargetAssignment>(
      assignments.map((a) => [a.agentId, a]),
    );
    const teamAgentIds = new Set<string>([
      target.teamLeadId,
      ...assignments.map((a) => a.agentId),
      ...[...usersByAgentId.values()].filter(user => user.teamLeadId === target.teamLeadId &&
        ((agentStatsByUserId[user.$id]?.achieved ?? 0) !== 0 ||
          (followupsByAgentId[user.$id] ?? 0) !== 0 ||
          (metric === "closures" && Boolean(input.closuresByUserId?.[user.$id])))).map(user => user.$id),
    ]);

    const agents: TargetReportAgentRow[] = [];
    
    let sumOfOthers = 0;
    for (const [agentId, assignment] of assignmentsByAgent.entries()) {
      if (agentId !== target.teamLeadId) {
        sumOfOthers += assignment.amount;
      }
    }
    const calculatedTlTarget = needsNewSplit ? 0 : Math.max(0, target.totalAmount - sumOfOthers);

    let teamTarget = 0;
    let teamAchieved = 0;
    let teamClosures = 0;

    for (const agentId of teamAgentIds) {
      if (!usersByAgentId.has(agentId) || resolvedAgentIds.has(agentId)) continue;
      resolvedAgentIds.add(agentId);
      const agent = usersByAgentId.get(agentId)!;
      const stats = agentStatsByUserId[agentId] || {
        achieved: 0, leadCount: 0, referralExcludedCount: 0, notInterestedCount: 0
      };
      let achieved = stats.achieved;
      achieved += followupsByAgentId[agentId] ?? 0;
      // technicalPaymentsByAgentId is already included in stats.achieved (via daily stats upfrontRevenue)
      const assignment = assignmentsByAgent.get(agentId);
      const agentTarget = agentId === target.teamLeadId ? calculatedTlTarget : (assignment?.amount ?? 0);
      teamTarget += agentTarget;
      teamAchieved += achieved;
      const closures = input.closuresByUserId?.[agentId] ?? 0;
      teamClosures += closures;
      
      const branchId = getPrimaryBranchId(agent) || 'unassigned';
      const branchName = input.branchMap?.get(branchId) || "";

      agents.push({
        userId: agentId,
        userName: agent.name,
        target: agentTarget,
        achieved,
        closures,
        bgcAmount: input.bgcByAgentId?.[agentId] ?? 0,
        otherAmount: input.otherByAgentId?.[agentId] ?? 0,
        followupsAmount: (followupsByAgentId[agentId] ?? 0) - (input.bgcByAgentId?.[agentId] ?? 0) - (input.otherByAgentId?.[agentId] ?? 0),
        percent: toPercent(metric === "closures" ? closures : achieved, agentTarget),
        leadCount: stats.leadCount,
        referralExcludedCount: stats.referralExcludedCount,
        notInterestedCount: stats.notInterestedCount,
        branchName,
        branches: branchId === 'unassigned' ? [] : [{ id: branchId, name: branchName || branchId, primary: true }],
      });
    }

    agents.sort((a, b) => {
      const branchA = a.branchName || "";
      const branchB = b.branchName || "";
      if (branchA !== branchB) return branchA.localeCompare(branchB);
      return (metric === "closures" ? (b.closures ?? 0) - (a.closures ?? 0) : b.achieved - a.achieved) || a.userName.localeCompare(b.userName);
    });

    // If no assignments were entered but a team total exists, surface
    // that number as a fallback so the percent still makes sense.
    const effectiveTarget = metric === "closures" || !teamTarget ? target.totalAmount : teamTarget;
    const needsSplit = needsNewSplit || (teamTarget === 0 && target.totalAmount > 0);

    rows.push({
      teamLeadId: target.teamLeadId,
      teamLeadName: target.teamLeadName || target.teamLeadId,
      metric,
      target: effectiveTarget,
      achieved: teamAchieved,
      closures: teamClosures,
      percent: toPercent(metric === "closures" ? teamClosures : teamAchieved, effectiveTarget),
      agents,
      needsSplit,
    });

  }

  // Keep revenue visible even without a target assignment. Admin/Monitor
  // contributions retain their existing automatic target; other profiles use 0.
  for (const [userId, user] of usersByAgentId) {
    if (resolvedAgentIds.has(userId)) continue;
    const stats = agentStatsByUserId[userId];
    const achieved = (stats?.achieved ?? 0) + (followupsByAgentId[userId] ?? 0);
    const closures = input.closuresByUserId?.[userId] ?? 0;
    if (achieved === 0 && closures === 0) continue;
    const autoTarget = user.role === 'admin' || user.role === 'monitor';
    const target = autoTarget ? Math.max(0, achieved) : 0;
    const percent = toPercent(achieved, target);
    const primary = getPrimaryBranchId(user);
    const agent: TargetReportAgentRow = { userId, userName: user.name, target, achieved, closures, percent,
      bgcAmount: input.bgcByAgentId?.[userId] ?? 0,
      otherAmount: input.otherByAgentId?.[userId] ?? 0,
      followupsAmount: (followupsByAgentId[userId] ?? 0) - (input.bgcByAgentId?.[userId] ?? 0) - (input.otherByAgentId?.[userId] ?? 0),
      leadCount: stats?.leadCount ?? 0, referralExcludedCount: stats?.referralExcludedCount ?? 0,
      notInterestedCount: stats?.notInterestedCount ?? 0, branchName: primary ? input.branchMap?.get(primary) || primary : '',
      branches: primary ? [{ id: primary, name: input.branchMap?.get(primary) || primary, primary: true }] : [] };
    rows.push({ teamLeadId: userId, teamLeadName: `${user.name} (${autoTarget ? user.role === 'admin' ? 'Admin' : 'Monitor' : 'No target assigned'})`,
      target, achieved, percent, agents: [agent], needsSplit: false, kind: 'contributor' });
    resolvedAgentIds.add(userId);
  }

  if (input.unassignedFollowupsAmount) {
    const name = 'Unassigned manual follow-ups';
    const agent: TargetReportAgentRow = { userId: UNASSIGNED_FOLLOWUP_PROFILE_ID, userName: name,
      target: 0, achieved: input.unassignedFollowupsAmount, followupsAmount: input.unassignedFollowupsAmount,
      percent: null, leadCount: 0, referralExcludedCount: 0, notInterestedCount: 0 };
    rows.push({ teamLeadId: UNASSIGNED_FOLLOWUP_PROFILE_ID, teamLeadName: name, target: 0,
      achieved: agent.achieved, percent: null, agents: [agent], needsSplit: false, kind: 'contributor' });
  }

  rows.sort((a, b) => b.achieved - a.achieved || a.teamLeadName.localeCompare(b.teamLeadName));

  return {
    rows,
    totals: summarizeTargetReport(rows),
    unresolvedAgentIds: Array.from(usersByAgentId.keys()).filter((id) => !resolvedAgentIds.has(id)),
  };
}

function summarizeTargetReport(rows: TargetReportTlRow[]): TargetReportTotals {
  const amountRows = rows.filter(row => row.metric !== "closures");
  const closureRows = rows.filter(row => row.metric === "closures");
  const target = amountRows.reduce((sum, row) => sum + row.target, 0);
  const amountAchieved = amountRows.reduce((sum, row) => sum + row.achieved, 0);
  const closureTarget = closureRows.reduce((sum, row) => sum + row.target, 0);
  const closures = closureRows.reduce((sum, row) => sum + (row.closures ?? 0), 0);

  return {
    target,
    achieved: rows.reduce((sum, row) => sum + row.achieved, 0),
    percent: toPercent(amountAchieved, target),
    agentCount: rows.reduce((sum, row) =>
      sum + row.agents.filter(agent => agent.userId !== UNASSIGNED_FOLLOWUP_PROFILE_ID).length, 0),
    ...(closureRows.length ? {
      closureProgress: { target: closureTarget, achieved: closures, percent: toPercent(closures, closureTarget) },
    } : {}),
  };
}

/**
 * Filter the target report result to show only a specific agent's row.
 * Used when an agent views the report — they should see only their own
 * target (from assignments) and achievement, not the full team view.
 */
export function filterTargetReportForAgent(
  result: TargetReportResult,
  agentId: string,
): TargetReportResult {
  // Find the agent's row across all team rows
  for (const row of result.rows) {
    const agentRow = row.agents.find((a) => a.userId === agentId);
    if (agentRow) {
      const personalRow = {
        ...row,
        target: agentRow.target,
        achieved: agentRow.achieved,
        closures: agentRow.closures,
        percent: agentRow.percent,
        agents: [agentRow],
      };
      return {
        rows: [personalRow],
        totals: summarizeTargetReport([personalRow]),
        unresolvedAgentIds: [],
      };
    }
  }

  // Agent has no row (no target assigned) — return empty result
  return {
    rows: [],
    totals: {
      target: 0,
      achieved: 0,
      percent: null,
      agentCount: 0,
    },
    unresolvedAgentIds: [],
  };
}
