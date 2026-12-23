"use server";

import { getReopenedLeadMetadataPatch } from "@/lib/utils/lead-payment-cycle";

import { ID, Query } from "node-appwrite";
import { createAdminClient } from "@/lib/server/appwrite";
import { createNotificationsForRecipients } from "@/lib/server/notifications";
import { assertAuthenticatedUserId } from "@/lib/server/current-user";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { isRoleEligibleForComponent } from "@/lib/constants/component-access";
import { getAppwriteErrorMessage } from "@/lib/server/appwrite-errors";
import type {
  FormField,
  Lead,
  LeadNote,
  LeadNoteVisibility,
  NotificationRecord,
  User,
  UserRole,
} from "@/lib/types";
import { getLeadAction } from "@/app/actions/lead/queries";
import { assertLeadUpdateAllowed } from "@/app/actions/lead/visibility";
import { normalizeLeadStatus } from "@/lib/utils/lead-status-workflow";
import { isAdminLikeReadAllRole } from "@/lib/utils/role-utils";
import { filterResolvedPaymentReminders, isPaymentReminder } from '@/lib/server/payment-reminder-notifications';

async function getActor(userId: string): Promise<User> {
  await assertAuthenticatedUserId(userId);
  const { databases } = await createAdminClient();
  const doc = await (async () => {
    try {
      return await databases.getDocument(DATABASE_ID, COLLECTIONS.USERS, userId);
    } catch (error) {
      throw new Error(getAppwriteErrorMessage(error));
    }
  })();
  return {
    $id: doc.$id,
    name: doc.name,
    email: doc.email,
    role: doc.role,
    teamLeadId: doc.teamLeadId || null,
    branchIds: doc.branchIds || [],
    branchId: doc.branchId || null,
    department: (doc.department as User["department"]) || "sales",
    isActive: doc.isActive ?? true,
    $createdAt: doc.$createdAt,
    $updatedAt: doc.$updatedAt,
  } as User;
}

function ensureComponentAccess(role: UserRole, componentKey: Parameters<typeof isRoleEligibleForComponent>[0]) {
  if (!isRoleEligibleForComponent(componentKey, role)) {
    throw new Error("Not authorized");
  }
}

function ensureLeadershipRead(role: UserRole) {
  if (!["admin", "developer", "monitor", "operations", "team_lead"].includes(role)) {
    throw new Error("Not authorized");
  }
}

function ensureCanMutate(role: UserRole) {
  if (role === "operations") {
    throw new Error("Not authorized");
  }
}

function ensureLeadershipMutation(role: UserRole) {
  ensureLeadershipRead(role);
  ensureCanMutate(role);
}

function getLeadDisplayName(lead: Lead): string {
  try {
    const data = JSON.parse(lead.data) as Record<string, unknown>;
    const firstName = String(data.firstName ?? "").trim();
    const lastName = String(data.lastName ?? "").trim();
    const company = String(data.company ?? "").trim();
    const email = String(data.email ?? "").trim();
    return [firstName, lastName].filter(Boolean).join(" ") || company || email || "Lead";
  } catch {
    return "Lead";
  }
}

function getDefaultReviewFormFields(): FormField[] {
  return [
    { id: "1", type: "text", label: "First Name", key: "firstName", required: true, visible: true, order: 1 },
    { id: "2", type: "text", label: "Last Name", key: "lastName", required: false, visible: true, order: 2 },
    { id: "3", type: "email", label: "Email", key: "email", required: true, visible: true, order: 3 },
    { id: "4", type: "phone", label: "Phone", key: "phone", required: false, visible: true, order: 4 },
    { id: "5", type: "text", label: "Company", key: "company", required: false, visible: true, order: 5 },
    { id: "7", type: "dropdown", label: "Status", key: "status", required: true, visible: true, order: 7 },
    { id: "13", type: "textarea", label: "Notes", key: "notes", required: false, visible: true, order: 11 },
    { id: "15", type: "text", label: "Amount ($)", key: "amount", required: false, visible: true, order: 12 },
  ];
}

async function listVisibleReviewUsers(actor: User): Promise<User[]> {
  const { databases } = await createAdminClient();
  const queries: string[] = [];

  if (actor.role === "admin") {
    queries.push(Query.equal("role", ["team_lead", "agent"]));
  } else if (actor.role === "team_lead") {
    queries.push(Query.equal("role", "agent"));
    queries.push(Query.equal("teamLeadId", actor.$id));
  } else {
    return [];
  }

  queries.push(Query.limit(200));

  const response = await databases.listDocuments(DATABASE_ID, COLLECTIONS.USERS, queries);
  return response.documents
    .filter((doc) => doc.$id !== actor.$id)
    .map((doc) => ({
      $id: doc.$id,
      name: doc.name,
      email: doc.email,
      role: doc.role,
      teamLeadId: doc.teamLeadId || null,
      branchIds: doc.branchIds || [],
      branchId: doc.branchId || null,
      $createdAt: doc.$createdAt,
      $updatedAt: doc.$updatedAt,
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name))) as User[];
}

async function listCurrentFormFields(): Promise<FormField[]> {
  const { databases } = await createAdminClient();

  try {
    const config = await databases.getDocument(DATABASE_ID, COLLECTIONS.FORM_CONFIG, "current");
    return JSON.parse(config.fields as string) as FormField[];
  } catch (error: unknown) {
    const appwriteError = error as { code?: number; message?: string };
    if (appwriteError.code === 404 || appwriteError.message?.includes("not found")) {
      return getDefaultReviewFormFields();
    }
    throw error;
  }
}

export async function updateLeadFollowUpAction(input: {
  actorId: string;
  leadId: string;
  nextFollowUpAt?: string | null;
  nextAction?: string | null;
  lastContactedAt?: string | null;
  followUpStatus?: string | null;
}): Promise<Lead> {
  const actor = await getActor(input.actorId);
  ensureComponentAccess(actor.role, "leads");
  ensureCanMutate(actor.role);

  const { databases } = await createAdminClient();
  const currentLead = await databases.getDocument(DATABASE_ID, COLLECTIONS.LEADS, input.leadId);
  const nextFollowUpAt = input.nextFollowUpAt ?? null;
  const nextAction = input.nextAction ?? null;
  const lastContactedAt = input.lastContactedAt ?? null;
  const previousLead = currentLead as unknown as Lead;
  const shouldResetToPending =
    Boolean(nextFollowUpAt) &&
    nextFollowUpAt !== (previousLead.nextFollowUpAt ?? null) &&
    (previousLead.followUpStatus === "completed" || input.followUpStatus === "completed");
  const followUpStatus = shouldResetToPending ? "pending" : (input.followUpStatus ?? "pending");
  const doc = await databases.updateDocument(
    DATABASE_ID,
    COLLECTIONS.LEADS,
    input.leadId,
    {
      nextFollowUpAt,
      nextAction,
      lastContactedAt,
      followUpStatus,
      ...getReopenedLeadMetadataPatch(
        previousLead, { nextFollowUpAt, nextAction, lastContactedAt, followUpStatus }, actor.$id, actor.name,
        new Date().toISOString(), ID.unique(),
      ),
    }
  );

  const updatedLead = doc as unknown as Lead;
  if (updatedLead.nextFollowUpAt && updatedLead.followUpStatus !== "completed") {
    await createNotificationsForRecipients(
      databases,
      [updatedLead.assignedToId, updatedLead.ownerId],
      {
        type: "follow_up",
        title: "Follow-up scheduled",
        body: `${actor.name} scheduled ${updatedLead.nextAction || "a follow-up"} for ${getLeadDisplayName(updatedLead)}.`,
        targetId: updatedLead.$id,
        targetType: "LEAD",
      }
    );
  } else if (previousLead.nextFollowUpAt && updatedLead.followUpStatus === "completed") {
    await createNotificationsForRecipients(
      databases,
      [updatedLead.assignedToId, updatedLead.ownerId],
      {
        type: "follow_up_completed",
        title: "Follow-up completed",
        body: `${actor.name} marked the follow-up for ${getLeadDisplayName(updatedLead)} complete.`,
        targetId: updatedLead.$id,
        targetType: "LEAD",
      }
    );
  }

  try {
    const followUpChanges: Record<string, { from: unknown; to: unknown }> = {};
    const previous = {
      nextFollowUpAt: previousLead.nextFollowUpAt ?? null,
      nextAction: previousLead.nextAction ?? null,
      lastContactedAt: previousLead.lastContactedAt ?? null,
      followUpStatus: previousLead.followUpStatus ?? null,
    };
    const next = {
      nextFollowUpAt,
      nextAction,
      lastContactedAt,
      followUpStatus,
    };
    for (const key of Object.keys(next) as Array<keyof typeof next>) {
      const from = previous[key];
      const to = next[key];
      if (JSON.stringify(from) !== JSON.stringify(to)) {
        followUpChanges[key] = { from, to };
      }
    }

    if (Object.keys(followUpChanges).length > 0) {
      const nowIso = new Date().toISOString();
      await databases.createDocument(DATABASE_ID, "", ID.unique(), {
        action: "LEAD_UPDATE",
        actorId: actor.$id,
        actorName: actor.name,
        targetId: updatedLead.$id,
        targetType: "LEAD",
        metadata: JSON.stringify({
          kind: "FOLLOW_UP",
          leadName: getLeadDisplayName(updatedLead),
              snapshot: {
                nextFollowUpAt: updatedLead.nextFollowUpAt ?? null,
                nextAction: updatedLead.nextAction ?? null,
                lastContactedAt: updatedLead.lastContactedAt ?? null,
                followUpStatus: updatedLead.followUpStatus ?? null,
              },
          changes: followUpChanges,
        }),
        createdAt: nowIso,
      });
    }
  } catch {}

  return doc as unknown as Lead;
}

export async function listLeadNotesAction(actorId: string, leadId: string): Promise<LeadNote[]> {
  const actor = await getActor(actorId);
  if (!isRoleEligibleForComponent("leads", actor.role) && !isRoleEligibleForComponent("history", actor.role)) {
    throw new Error("Not authorized");
  }

  await getLeadAction(leadId, actor.$id);
  const { databases } = await createAdminClient();
  const visibility = [
    Query.equal("authorId", actor.$id),
    Query.equal("visibility", isAdminLikeReadAllRole(actor.role) || actor.role === "senior_tl" || actor.role === "team_lead"
      ? ["team", "leadership"]
      : ["team"]),
  ];
  const response = await databases.uncachedReads.listDocuments(
    DATABASE_ID,
    COLLECTIONS.LEAD_NOTES,
    [Query.equal("leadId", leadId), Query.or(visibility), Query.orderDesc("createdAt"), Query.orderDesc("$id"), Query.limit(100)]
  );
  return response.documents as unknown as LeadNote[];
}

export async function createLeadNoteAction(input: {
  actorId: string;
  leadId: string;
  body: string;
  visibility: LeadNoteVisibility;
}): Promise<LeadNote> {
  const actor = await getActor(input.actorId);
  ensureComponentAccess(actor.role, "leads");
  ensureCanMutate(actor.role);

  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body || body.length > 10_000) throw new Error("Enter a note of 1 to 10,000 characters.");
  if (!["team", "leadership", "private"].includes(input.visibility)) throw new Error("Invalid note visibility.");

  const lead = await getLeadAction(input.leadId, actor.$id);
  if (normalizeLeadStatus(lead.status) === "notinterested") throw new Error("Not authorized");
  const { databases } = await createAdminClient();
  await assertLeadUpdateAllowed(databases, actor, lead);
  const doc = await databases.createDocument(
    DATABASE_ID,
    COLLECTIONS.LEAD_NOTES,
    ID.unique(),
    {
      leadId: input.leadId,
      authorId: actor.$id,
      authorName: actor.name,
      body,
      visibility: input.visibility,
      createdAt: new Date().toISOString(),
    }
  );
  return doc as unknown as LeadNote;
}

export async function listNotificationsAction(actorId: string): Promise<NotificationRecord[]> {
  return (await refreshNotificationsAction(actorId)).notifications ?? [];
}

/**
 * Load the actor's notifications, or answer `notifications: null` when nothing
 * changed since `knownMarker`. One uncached row (the newest change plus Appwrite's
 * total) decides that, so an idle refresh costs one read instead of the whole
 * list, and another server instance's writes are always seen.
 */
export async function refreshNotificationsAction(
  actorId: string,
  knownMarker?: string | null,
): Promise<{ marker: string | null; notifications: NotificationRecord[] | null }> {
  const actor = await getActor(actorId);
  ensureComponentAccess(actor.role, "notifications");

  const { databases } = await createAdminClient();
  // Taken before the list: a write in between makes the next marker differ.
  // If only this check fails, load the list as usual rather than failing the bell.
  const probe = await databases.uncachedReads.listDocuments(DATABASE_ID, COLLECTIONS.NOTIFICATIONS, [
    Query.equal("recipientId", actor.$id), Query.orderDesc("$updatedAt"), Query.select(["$id", "$updatedAt"]), Query.limit(1),
  ]).catch(() => null);
  const newest = probe?.documents[0];
  const marker = probe && `${probe.total}:${newest?.$id ?? ''}:${newest?.$updatedAt ?? ''}`;
  if (marker && knownMarker === marker) return { marker, notifications: null };

  const readList = () => databases.listDocuments(DATABASE_ID, COLLECTIONS.NOTIFICATIONS,
    [Query.equal("recipientId", actor.$id), Query.orderDesc("createdAt"), Query.limit(100)]);
  let response = await readList();
  // This instance may hold a list cached before another instance's write.
  const current = !probe || response.total === probe.total &&
    (!newest || response.documents.some(doc => doc.$id === newest.$id && doc.$updatedAt === newest.$updatedAt));
  if (!current) {
    databases.clearReadCacheForCollection(COLLECTIONS.NOTIFICATIONS);
    response = await readList();
  }
  const notifications = response.documents as unknown as NotificationRecord[];
  // Payment activity resolves a reminder without changing it, so a list holding
  // reminders gets no marker and is always checked in full.
  const nextMarker = notifications.some(isPaymentReminder) ? null : marker;
  try {
    return { marker: nextMarker, notifications: await filterResolvedPaymentReminders(databases, notifications) };
  } catch (error) {
    // A temporary payment-source outage must not hide unrelated notifications.
    console.error('Failed to refresh payment reminder activity:', error);
    return { marker: nextMarker, notifications };
  }
}

export async function markNotificationReadAction(
  actorId: string,
  notificationId: string
): Promise<NotificationRecord> {
  const actor = await getActor(actorId);
  ensureComponentAccess(actor.role, "notifications");

  const { databases } = await createAdminClient();
  const existing = await databases.getDocument(DATABASE_ID, COLLECTIONS.NOTIFICATIONS, notificationId);
  if (existing.recipientId !== actor.$id) {
    throw new Error("Not authorized");
  }

  const doc = await databases.updateDocument(
    DATABASE_ID,
    COLLECTIONS.NOTIFICATIONS,
    notificationId,
    { readAt: new Date().toISOString() }
  );

  try {
    if (
      actor.role === "team_lead" &&
      existing.type === "lead_unassigned" &&
      typeof existing.targetId === "string" &&
      existing.targetId
    ) {
      const leadId = existing.targetId;

      const lead = await databases.getDocument(
        DATABASE_ID,
        COLLECTIONS.LEADS,
        leadId
      ) as unknown as Lead;

      if (!lead.isClosed && !lead.assignedToId) {
        const alreadyEscalated = await databases.listDocuments(
          DATABASE_ID,
          COLLECTIONS.NOTIFICATIONS,
          [
            Query.equal("type", "lead_unassigned_escalation"),
            Query.equal("targetId", leadId),
            Query.limit(1),
          ]
        );

        if (alreadyEscalated.documents.length === 0) {
          const admins = await databases.listDocuments(
            DATABASE_ID,
            COLLECTIONS.USERS,
            [Query.equal("role", "admin"), Query.limit(5000)]
          );

          const adminIds = admins.documents.map((adminDoc: any) => String(adminDoc.$id));
          const leadName = getLeadDisplayName(lead);

          await createNotificationsForRecipients(databases, adminIds, {
            type: "lead_unassigned_escalation",
            title: "Lead not assigned by Team Lead",
            body: `${actor.name} has viewed an unassigned lead (${leadName}) but it is still not assigned to any agent.`,
            targetId: leadId,
            targetType: "LEAD",
          });
        }
      }
    }
  } catch (error) {
    console.error("Failed to escalate lead assignment notification:", error);
  }

  return doc as unknown as NotificationRecord;
}

export async function clearAllNotificationsAction(actorId: string): Promise<{ deletedCount: number }> {
  const actor = await getActor(actorId);
  ensureComponentAccess(actor.role, "notifications");

  const { databases } = await createAdminClient();
  const response = await databases.listDocuments(
    DATABASE_ID,
    COLLECTIONS.NOTIFICATIONS,
    [Query.equal("recipientId", actor.$id), Query.limit(2000)]
  );

  const docs = response.documents as Array<{ $id: string }>;
  if (docs.length === 0) {
    return { deletedCount: 0 };
  }

  let deletedCount = 0;
  for (const doc of docs) {
    await databases.deleteDocument(
      DATABASE_ID,
      COLLECTIONS.NOTIFICATIONS,
      doc.$id
    );
    deletedCount += 1;
  }

  return { deletedCount };
}
