"use server";

import { ID, Query } from "node-appwrite";
import { createAdminClient } from "@/lib/server/appwrite";
import { assertAuthenticatedUserId } from "@/lib/server/current-user";
import { listAllDocuments } from "@/lib/server/appwrite-pagination";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { isRoleEligibleForComponent } from "@/lib/constants/component-access";
import { monthlyTargetAssignmentGroup } from "@/lib/utils/monthly-target";
import type { MonthlyTarget, MonthlyTargetAssignment, MonthlyTargetMetric, User } from "@/lib/types";
import { getAgentsByTeamLead, getUserByIdOrNull } from "@/lib/services/user-service";
import { getAppwriteErrorMessage } from "@/lib/server/appwrite-errors";

/**
 * Server actions for the monthly-target feature.
 *
 * Two collections are involved:
 *   • `monthly_targets`            — one row per (team_lead_id, month_key),
 *                                    carrying the team total set by an admin.
 *   • `monthly_target_assignments` — one row per (monthly_target_id, agent_id),
 *                                    carrying the per-agent split set by the TL.
 *
 * Admin sets the team total. The TL splits it across agents. The
 * report computes progress from payments or closed leads according to
 * the team target's metric.
 *
 * Saves send no email. A real change stamps the team target's `updatedAt`;
 * the 9 AM Eastern job emails each team changed the previous day
 * (see lib/server/target-assignment-email.ts).
 */

// ─── Helpers ─────────────────────────────────────────────────────────────

async function getActor(userId: string): Promise<User> {
  await assertAuthenticatedUserId(userId);
  const { databases } = await createAdminClient();
  try {
    const doc = await databases.getDocument(DATABASE_ID, COLLECTIONS.USERS, userId);
    return {
      $id: doc.$id,
      name: doc.name,
      email: doc.email,
      role: doc.role,
      teamLeadId: doc.teamLeadId || null,
      branchIds: doc.branchIds || [],
      branchId: doc.branchId || null,
      // `department` defaults to "sales" — anything that isn't explicitly
      // "resume" is treated as sales per `normalizeDepartment` in
      // lib/services/user-service.ts. The target-report page is
      // sales-only, so the value is read here so callers can use it to
      // filter the readable TL / agent set.
      department: doc.department === "resume" ? "resume" : "sales",
      isActive: doc.isActive ?? true,
      $createdAt: doc.$createdAt,
      $updatedAt: doc.$updatedAt,
    } as User;
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

function isAdminLike(role: User["role"]): boolean {
  return role === "admin" || role === "developer" || role === "monitor" || role === "operations";
}

function isTargetReportEligible(role: User["role"]): boolean {
  return isRoleEligibleForComponent("target-report", role);
}

/**
 * True when `doc.department` is "sales" — the only department the
 * Target Report covers. Resume-department users are out of scope
 * because the report aggregates money and lead counts from the
 * sales CRM.
 *
 * The Appwrite `users.department` field is a free-form string in
 * practice; we treat anything that isn't exactly "resume" as "sales",
 * matching `normalizeDepartment` in lib/services/user-service.ts.
 */
function isSalesDepartmentDoc(doc: { department?: unknown }): boolean {
  return doc?.department !== "resume";
}

function parseAmount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value === "string" && value.trim() !== "") {
    const num = Number(value);
    return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
  }
  return 0;
}

function mapTarget(doc: any): MonthlyTarget {
  return {
    $id: doc.$id,
    teamLeadId: typeof doc.teamLeadId === "string" ? doc.teamLeadId : "",
    teamLeadName: typeof doc.teamLeadName === "string" ? doc.teamLeadName : null,
    monthKey: typeof doc.monthKey === "string" ? doc.monthKey : "",
    totalAmount: parseAmount(doc.totalAmount),
    metric: doc.metric === "closures" ? "closures" : "amount",
    assignmentGroupId: typeof doc.assignmentGroupId === "string" ? doc.assignmentGroupId : null,
    note: typeof doc.note === "string" ? doc.note : null,
    createdById: typeof doc.createdById === "string" ? doc.createdById : "",
    createdByName: typeof doc.createdByName === "string" ? doc.createdByName : null,
    createdAt:
      typeof doc.$createdAt === "string" ? doc.$createdAt : new Date().toISOString(),
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
    updatedById: typeof doc.updatedById === "string" ? doc.updatedById : null,
    updatedByName: typeof doc.updatedByName === "string" ? doc.updatedByName : null,
  };
}

function mapAssignment(doc: any, targetId: string): MonthlyTargetAssignment {
  return {
    $id: doc.$id,
    monthlyTargetId: targetId,
    teamLeadId: typeof doc.teamLeadId === "string" ? doc.teamLeadId : "",
    agentId: typeof doc.agentId === "string" ? doc.agentId : "",
    agentName: typeof doc.agentName === "string" ? doc.agentName : null,
    amount: parseAmount(doc.amount),
    createdAt:
      typeof doc.$createdAt === "string" ? doc.$createdAt : new Date().toISOString(),
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
    updatedById: typeof doc.updatedById === "string" ? doc.updatedById : null,
    updatedByName: typeof doc.updatedByName === "string" ? doc.updatedByName : null,
  };
}

function assertMonthKey(monthKey: string): void {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new Error("Invalid month. Use YYYY-MM.");
  }
}

// ─── Team-lead scope helpers ─────────────────────────────────────────────

/**
 * Returns the list of TL ids whose monthly-targets the actor is allowed
 * to read:
 *   • Admin-like: every TL on the platform.
 *   • Team lead:  just themselves.
 *   • Agent:      just the TL they report to.
 *   • Other roles: empty.
 */
async function resolveReadableTeamLeadIds(actor: User): Promise<string[]> {
  if (actor.role === "team_lead") {
    return [actor.$id];
  }
  if (actor.role === "agent" || actor.role === "lead_generation") {
    if (actor.teamLeadId) return [actor.teamLeadId];
    return [];
  }
  if (isAdminLike(actor.role)) {
    const { databases } = await createAdminClient();
    const tlDocs = await listAllDocuments<any>({
      databases,
      databaseId: DATABASE_ID,
      collectionId: COLLECTIONS.USERS,
      queries: [Query.equal("role", "team_lead"), Query.select(["$id", "department"])],
      pageLimit: 100,
      maxPages: 200,
    });
    // Sales-only — exclude resume-department TLs so an admin's report
    // never surfaces resume teams. Department is checked in memory
    // because the Appwrite `users` collection stores it as a free-form
    // string.
    return Array.from(new Set(tlDocs.filter(isSalesDepartmentDoc).map((d) => d.$id)));
  }
  return [];
}

/**
 * Returns the list of agent ids whose achievements the actor is allowed
 * to read on the target report:
 *   • Admin-like: every agent / lead_generation user on the platform.
 *   • Team lead:  themselves + their direct reports.
 *   • Agent:      just themselves.
 *   • Other roles: empty.
 */
async function resolveReadableAgentIds(actor: User): Promise<string[]> {
  if (actor.role === "agent" || actor.role === "lead_generation") {
    return [actor.$id];
  }
  if (actor.role === "team_lead") {
    // Sales-only — getAgentsByTeamLead already accepts a department
    // scope; "sales" filters resume agents out of the report.
    const agents = await getAgentsByTeamLead(actor.$id, "sales");
    const ids = new Set<string>([actor.$id, ...agents.map((a) => a.$id)]);
    return Array.from(ids);
  }
  if (isAdminLike(actor.role)) {
    const { databases } = await createAdminClient();
    const docs = await listAllDocuments<any>({
      databases,
      databaseId: DATABASE_ID,
      collectionId: COLLECTIONS.USERS,
      queries: [
        Query.or([Query.equal("role", "agent"), Query.equal("role", "lead_generation")]),
        Query.select(["$id", "department"]),
      ],
      pageLimit: 100,
      maxPages: 200,
    });
    // Sales-only — drop resume agents in memory. The `users` collection
    // stores `department` as a free-form string.
    return Array.from(new Set(docs.filter(isSalesDepartmentDoc).map((d) => d.$id)));
  }
  return [];
}

// ─── Read actions ───────────────────────────────────────────────────────

export async function listMonthlyTargetsAction(input: {
  actorId: string;
  monthKey?: string;
}): Promise<MonthlyTarget[]> {
  const actor = await getActor(input.actorId);
  if (!isTargetReportEligible(actor.role)) {
    throw new Error("Not authorized");
  }

  const readableTlIds = await resolveReadableTeamLeadIds(actor);
  if (readableTlIds.length === 0) return [];

  const { databases } = await createAdminClient();
  const queries: any[] = [Query.equal("teamLeadId", readableTlIds)];
  if (input.monthKey) {
    assertMonthKey(input.monthKey);
    queries.push(Query.equal("monthKey", input.monthKey));
  }

  const docs = await listAllDocuments<any>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.MONTHLY_TARGETS,
    queries,
    pageLimit: 100,
    maxPages: 200,
  });

  return docs.map(mapTarget);
}

export async function listMonthlyTargetAssignmentsAction(input: {
  actorId: string;
  monthlyTargetId: string;
}): Promise<MonthlyTargetAssignment[]> {
  const actor = await getActor(input.actorId);
  if (!isTargetReportEligible(actor.role)) {
    throw new Error("Not authorized");
  }

  const { databases } = await createAdminClient();
  const targetDoc = await databases
    .getDocument(DATABASE_ID, COLLECTIONS.MONTHLY_TARGETS, input.monthlyTargetId)
    .catch(() => null);
  if (!targetDoc) return [];

  const readableTlIds = await resolveReadableTeamLeadIds(actor);
  if (!readableTlIds.includes(String(targetDoc.teamLeadId))) {
    throw new Error("Not authorized");
  }

  const docs = await listAllDocuments<any>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS,
    queries: [Query.equal("monthlyTargetId", monthlyTargetAssignmentGroup(mapTarget(targetDoc)))],
    pageLimit: 200,
    maxPages: 50,
  });

  return docs.map(doc => mapAssignment(doc, input.monthlyTargetId));
}

/**
 * Convenience for the report page: returns a `monthKey -> target` map
 * for every TL the actor can read, and a `monthlyTargetId ->
 * assignments[]` map for the same.
 */
export async function listMonthlyTargetsWithAssignmentsAction(input: {
  actorId: string;
  monthKey: string;
}): Promise<{
  targets: MonthlyTarget[];
  assignmentsByTargetId: Record<string, MonthlyTargetAssignment[]>;
}> {
  const actor = await getActor(input.actorId);
  if (!isTargetReportEligible(actor.role)) {
    throw new Error("Not authorized");
  }

  const targets = await listMonthlyTargetsAction({
    actorId: input.actorId,
    monthKey: input.monthKey,
  });
  if (targets.length === 0) {
    return { targets: [], assignmentsByTargetId: {} };
  }

  const { databases } = await createAdminClient();
  const targetIdsByGroup = new Map(targets.map(target => [monthlyTargetAssignmentGroup(target), target.$id]));
  const allAssignments = await listAllDocuments<any>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS,
    queries: [Query.equal("monthlyTargetId", [...targetIdsByGroup.keys()])],
    pageLimit: 200,
    maxPages: 100,
  });

  const assignmentsByTargetId: Record<string, MonthlyTargetAssignment[]> = {};
  for (const doc of allAssignments) {
    const targetId = targetIdsByGroup.get(doc.monthlyTargetId);
    if (!targetId) continue;
    const a = mapAssignment(doc, targetId);
    if (!assignmentsByTargetId[a.monthlyTargetId]) {
      assignmentsByTargetId[a.monthlyTargetId] = [];
    }
    assignmentsByTargetId[a.monthlyTargetId].push(a);
  }

  return { targets, assignmentsByTargetId };
}

// ─── Write actions (admin) ───────────────────────────────────────────────

/**
 * Upsert the team-level target for a TL for a given month. Admin-only.
 * If a row already exists for (teamLeadId, monthKey) it is updated in
 * place; otherwise a new document is created.
 */
export async function upsertMonthlyTeamTargetAction(input: {
  actorId: string;
  teamLeadId: string;
  monthKey: string;
  totalAmount: number;
  metric?: MonthlyTargetMetric;
  note?: string | null;
}): Promise<MonthlyTarget> {
  const actor = await getActor(input.actorId);
  if (!isAdminLike(actor.role)) {
    throw new Error("Not authorized");
  }
  if (actor.role === "monitor" || actor.role === "operations") {
    throw new Error("Not authorized");
  }
  assertMonthKey(input.monthKey);

  const tl = await getUserByIdOrNull(input.teamLeadId);
  if (!tl || tl.role !== "team_lead") {
    throw new Error("Selected user is not a team lead");
  }
  // The target report is sales-only — refuse to write a target for a
  // TL from another department (e.g. resume).
  if (tl.department === "resume") {
    throw new Error("Cannot set a target for a non-sales team lead.");
  }

  const { databases } = await createAdminClient();
  const amount = parseAmount(input.totalAmount);
  const now = new Date().toISOString();

  const existing = await databases
    .listDocuments(DATABASE_ID, COLLECTIONS.MONTHLY_TARGETS, [
      Query.equal("teamLeadId", input.teamLeadId),
      Query.equal("monthKey", input.monthKey),
      Query.limit(1),
    ])
    .then((r) => r.documents[0] ?? null);

  const previousMetric = existing?.metric === "closures" ? "closures" : "amount";
  const metric = input.metric ?? previousMetric;
  if (metric !== "amount" && metric !== "closures") throw new Error("Select a valid target type.");
  if (metric === "closures" && (!Number.isSafeInteger(input.totalAmount) || input.totalAmount < 0)) {
    throw new Error("Enter a whole number of closures.");
  }
  const metricChanged = metric !== previousMetric;
  const changed = !existing || metricChanged || Number(existing.totalAmount) !== amount;
  const payload = {
    // Switching units invalidates the previous split in the same target write.
    metric,
    assignmentGroupId: metricChanged ? ID.unique() : existing?.assignmentGroupId ?? null,
    teamLeadId: input.teamLeadId,
    teamLeadName: tl.name,
    monthKey: input.monthKey,
    totalAmount: amount,
    note: input.note ?? null,
    createdById: existing?.createdById ?? actor.$id,
    createdByName: existing?.createdByName ?? actor.name,
    createdAt: existing?.$createdAt ?? now,
    // Only a real change schedules the next-morning team email.
    updatedAt: changed ? now : existing?.updatedAt ?? now,
    updatedById: changed ? actor.$id : existing?.updatedById ?? actor.$id,
    updatedByName: changed ? actor.name : existing?.updatedByName ?? actor.name,
  };

  const doc = existing
    ? await databases.updateDocument(
        DATABASE_ID,
        COLLECTIONS.MONTHLY_TARGETS,
        existing.$id,
        payload,
      )
    : await databases.createDocument(
        DATABASE_ID,
        COLLECTIONS.MONTHLY_TARGETS,
        ID.unique(),
        payload,
      );

  return mapTarget(doc);
}

// ─── Write actions (team lead) ───────────────────────────────────────────

/**
 * Replace the per-agent split for a given monthly target. Caller passes
 * the full list of agentId -> amount pairs they want stored; rows not
 * in the list are deleted. Restricted to the TL who owns the target.
 */
export async function replaceMonthlyTargetAssignmentsAction(input: {
  actorId: string;
  monthlyTargetId: string;
  assignmentGroupId?: string;
  assignments: Array<{ agentId: string; amount: number }>;
}): Promise<MonthlyTargetAssignment[]> {
  const actor = await getActor(input.actorId);
  if (actor.role !== "team_lead" && !isAdminLike(actor.role)) {
    throw new Error("Not authorized");
  }

  const { databases } = await createAdminClient();
  const target = await databases
    .getDocument(DATABASE_ID, COLLECTIONS.MONTHLY_TARGETS, input.monthlyTargetId)
    .catch(() => null);
  if (!target) throw new Error("Target not found");
  const targetTeamLeadId = String(target.teamLeadId);
  if (actor.role === "team_lead" && targetTeamLeadId !== actor.$id) {
    throw new Error("Not authorized");
  }

  const monthlyTarget = mapTarget(target);
  const assignmentGroupId = monthlyTargetAssignmentGroup(monthlyTarget);
  if ((input.assignmentGroupId ?? input.monthlyTargetId) !== assignmentGroupId) {
    throw new Error("The target type changed. Reload the report before splitting the new target.");
  }

  // Sales-only — getAgentsByTeamLead with "sales" scope drops resume
  // agents from `teamAgents`, so any assignment the caller submits for
  // a resume agent is silently filtered out by the sanitization loop
  // below.
  const teamAgents = await getAgentsByTeamLead(targetTeamLeadId, "sales");
  const validAgentIds = new Set<string>(teamAgents.map((a) => a.$id));
  
  // Allow assigning to the TL themselves (if they are a valid TL)
  const targetTlUser = await getUserByIdOrNull(targetTeamLeadId);
  if (targetTlUser && targetTlUser.role === "team_lead") {
    validAgentIds.add(targetTeamLeadId);
    if (!teamAgents.some(a => a.$id === targetTeamLeadId)) {
        teamAgents.push(targetTlUser);
    }
  }

  // Validate each eligible agent's submitted target in the team's unit.
  const cleaned: Array<{ agentId: string; agentName: string; amount: number }> = [];
  for (const a of input.assignments) {
    if (!a || typeof a.agentId !== "string" || !validAgentIds.has(a.agentId)) continue;
    if (monthlyTarget.metric === "closures" && (!Number.isSafeInteger(a.amount) || a.amount < 0)) {
      throw new Error("Enter a whole number of closures for each agent.");
    }
    const amount = parseAmount(a.amount);
    if (amount <= 0) continue;
    const agent = teamAgents.find((x) => x.$id === a.agentId);
    cleaned.push({
      agentId: a.agentId,
      agentName: agent?.name ?? a.agentId,
      amount,
    });
  }

  if (monthlyTarget.metric === "closures" &&
    cleaned.reduce((sum, assignment) => sum + assignment.amount, 0) > monthlyTarget.totalAmount) {
    throw new Error("Agent targets cannot exceed the team closure target.");
  }

  // Diff against existing rows.
  const existingDocs = await listAllDocuments<any>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS,
    queries: [Query.equal("monthlyTargetId", assignmentGroupId)],
    pageLimit: 200,
    maxPages: 10,
  });
  const existingByAgent = new Map<string, any>(
    existingDocs.map((d) => [String(d.agentId), d]),
  );
  const newAgentIds = new Set(cleaned.map((c) => c.agentId));

  const now = new Date().toISOString();
  const results: MonthlyTargetAssignment[] = [];

  for (const next of cleaned) {
    const existing = existingByAgent.get(next.agentId);
    if (existing) {
      const updated = await databases.updateDocument(
        DATABASE_ID,
        COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS,
        existing.$id,
        {
          amount: next.amount,
          agentName: next.agentName,
          updatedAt: now,
          updatedById: actor.$id,
          updatedByName: actor.name,
        },
      );
      results.push(mapAssignment(updated, input.monthlyTargetId));
    } else {
      const created = await databases.createDocument(
        DATABASE_ID,
        COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS,
        ID.unique(),
        {
          monthlyTargetId: assignmentGroupId,
          teamLeadId: targetTeamLeadId,
          agentId: next.agentId,
          agentName: next.agentName,
          amount: next.amount,
          createdAt: now,
          updatedAt: now,
          updatedById: actor.$id,
          updatedByName: actor.name,
        },
      );
      results.push(mapAssignment(created, input.monthlyTargetId));
    }
  }

  // Delete rows that disappeared from the new list.
  for (const existing of existingDocs) {
    if (!newAgentIds.has(String(existing.agentId))) {
      await databases.deleteDocument(
        DATABASE_ID,
        COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS,
        existing.$id,
      );
    }
  }

  // A changed split schedules the team's next-morning email (no email now).
  const splitChanged = cleaned.some(next => Number(existingByAgent.get(next.agentId)?.amount) !== next.amount) ||
    existingDocs.some(existing => !newAgentIds.has(String(existing.agentId)));
  if (splitChanged) {
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.MONTHLY_TARGETS, String(target.$id),
      { updatedAt: now, updatedById: actor.$id, updatedByName: actor.name });
  }
  return results;
}

// ─── Eligible team leads (for admin form) ───────────────────────────────

export interface TeamLeadOption {
  $id: string;
  name: string;
}

export async function listTeamLeadsForTargetAction(input: {
  actorId: string;
}): Promise<TeamLeadOption[]> {
  const actor = await getActor(input.actorId);
  if (!isAdminLike(actor.role)) {
    throw new Error("Not authorized");
  }
  const { databases } = await createAdminClient();
  const docs = await listAllDocuments<any>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.USERS,
    queries: [
      Query.equal("role", "team_lead"),
      Query.select(["$id", "name", "department"]),
      Query.orderAsc("name"),
    ],
    pageLimit: 100,
    maxPages: 50,
  });
  // Sales-only — drop resume TLs so the admin's "Set Team Target"
  // dropdown never offers a non-sales team.
  return docs.filter(isSalesDepartmentDoc).map((d) => ({
    $id: d.$id,
    name: typeof d.name === "string" ? d.name : "(unnamed)",
  }));
}

// ─── Eligible agents (for TL split form) ────────────────────────────────

export interface AgentOption {
  $id: string;
  name: string;
  email: string;
}

export async function listTeamAgentsForTargetAction(input: {
  actorId: string;
  teamLeadId?: string;
}): Promise<AgentOption[]> {
  const actor = await getActor(input.actorId);
  if (actor.role !== "team_lead" && !isAdminLike(actor.role)) {
    throw new Error("Not authorized");
  }
  
  if (actor.role === "team_lead" || (isAdminLike(actor.role) && input.teamLeadId)) {
    const targetTlId = input.teamLeadId ?? actor.$id;
    // Sales-only — getAgentsByTeamLead with "sales" scope excludes
    // resume agents from the split-form dropdown.
    const agents = await getAgentsByTeamLead(targetTlId, "sales");
    const options = agents.map((a) => ({
      $id: a.$id,
      name: a.name,
      email: a.email,
    }));
    
    const targetTlUser = await getActor(targetTlId).catch(() => null);
    if (targetTlUser && targetTlUser.role === "team_lead" && !options.some(o => o.$id === targetTlId)) {
        options.unshift({ $id: targetTlUser.$id, name: targetTlUser.name, email: targetTlUser.email });
    }
    return options;
  }
  // Admin read-only: every agent in the system (sales-only).
  const { databases } = await createAdminClient();
  const docs = await listAllDocuments<any>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.USERS,
    queries: [
      Query.or([Query.equal("role", "agent"), Query.equal("role", "lead_generation")]),
      Query.select(["$id", "name", "email", "department"]),
      Query.orderAsc("name"),
    ],
    pageLimit: 100,
    maxPages: 50,
  });
  return docs.filter(isSalesDepartmentDoc).map((d) => ({
    $id: d.$id,
    name: typeof d.name === "string" ? d.name : "(unnamed)",
    email: typeof d.email === "string" ? d.email : "",
  }));
}
