'use server';

import { callProfileId, findCallProfile, linkCallProfile } from '@/lib/server/call-profile';
import { scheduleResumeDeadline } from '@/lib/server/resume-deadline';
import { logAction } from '@/lib/services/audit-service';
import { revalidatePath } from 'next/cache';
import { ID, Query, type Databases } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { REQUIRED_DOCUMENTS } from '@/lib/constants/call-request-documents';
import { createAdminClient } from '@/lib/server/appwrite';
import { getAppwriteErrorMessage } from '@/lib/server/appwrite-errors';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { createNotificationsForRecipients } from '@/lib/server/notifications';
import type {
  CallRequest,
  CallRequestChatMessage,
  CallRequestChecklistItem,
  CallRequestStatus,
  User,
} from '@/lib/types';
import { isValidCallRequestStatus, RESUME_PROFILE_STAGES } from '@/lib/types';
import { getResumeTeamLeads, getResumeTeamLeadIds } from '@/lib/utils/resume-helpers';
import { canAssignCalls, canHandleCall, canReceiveCall } from '@/lib/utils/call-assignment';

type CallRequestDocument = CallRequest & { $id: string };

const STATUS_LABELS: Record<CallRequestStatus, string> = {
  not_called: 'Not called',
  pending_documents: 'Pending Documents',
  call_done: 'Call done',
  moved_to_marketing: 'Moved to Marketing',
};

export type CallRequestUserOption = Pick<User, '$id' | 'name' | 'email' | 'role'>;

function parseChat(raw: string | null | undefined): CallRequestChatMessage[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CallRequestChatMessage[]) : [];
  } catch {
    return [];
  }
}

function truncateBody(value: string) {
  const trimmed = value.trim();
  return trimmed.length <= 160 ? trimmed : `${trimmed.slice(0, 157)}...`;
}

// A pseudo-random-free id: chat messages are already ordered by createdAt and
// scoped to a single document, so a timestamp + index-free suffix is enough to
// key them in React. Math.random is avoided (unavailable in some runtimes).
function makeMessageId(existingCount: number) {
  return `m_${Date.now().toString(36)}_${existingCount}`;
}

function canManageCallRequests(user: User): boolean {
  const dept = (user as unknown as { department?: string }).department;
  if (
    user.role === 'admin' ||
    user.role === 'developer' ||
    user.role === 'monitor' ||
    user.role === 'operations'
  ) {
    return true;
  }
  return dept === 'resume';
}

async function getCallRequestDocument(databases: Pick<Databases, 'getDocument'>, requestId: string) {
  try {
    return (await databases.getDocument(
      DATABASE_ID,
      COLLECTIONS.CALL_REQUESTS,
      requestId,
    )) as unknown as CallRequestDocument;
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

// ─── Create (Sales side) ─────────────────────────────────────────────────────
export async function createCallRequestAction(input: {
  leadId: string;
  clientName: string;
  documentsChecklist: CallRequestChecklistItem[];
}) {
  const actor = await getAuthenticatedUserDoc();

  // Only Sales agents / team leads raise call requests. Leadership may too.
  const dept = (actor as unknown as { department?: string }).department;
  const isLeadership =
    actor.role === 'admin' ||
    actor.role === 'developer' ||
    actor.role === 'monitor' ||
    actor.role === 'operations';
  if (!isLeadership && dept !== 'sales') {
    throw new Error('Only Sales team members can raise call requests.');
  }
  if (!isLeadership && actor.role !== 'agent' && actor.role !== 'team_lead') {
    throw new Error('You are not allowed to raise call requests.');
  }

  if (!input.leadId) {
    throw new Error('A client is required.');
  }

  const submitted = new Map((Array.isArray(input.documentsChecklist) ? input.documentsChecklist : [])
    .filter(item => item && typeof item.key === 'string').map(item => [item.key, item]));
  const snapshot: CallRequestChecklistItem[] = REQUIRED_DOCUMENTS.map(doc => {
    const item = submitted.get(doc.key);
    if (item?.confirmed === true && item.notApplicable !== true) {
      return { key: doc.key, label: doc.label, confirmed: true };
    }
    if (doc.allowNotApplicable && item?.confirmed === false && item.notApplicable === true) {
      return { key: doc.key, label: doc.label, confirmed: false, notApplicable: true };
    }
    throw new Error('Complete the document checklist before requesting a call. Check ' + doc.label + '.');
  });

  const { databases } = await createAdminClient();
  const now = new Date().toISOString();

  // Both lead levels receive the alert. Ownership starts with an explicit assignment.
  const resumeTeamLeads = await getResumeTeamLeads(databases);
  try {
    const doc = await databases.createDocument(
      DATABASE_ID,
      COLLECTIONS.CALL_REQUESTS,
      ID.unique(),
      {
        leadId: input.leadId,
        clientName: input.clientName || 'Client',
        status: 'not_called' as CallRequestStatus,
        requestedById: actor.$id,
        requestedByName: actor.name,
        assignedToId: null,
        assignedToName: null,
        documentsChecklist: JSON.stringify(snapshot),
        chat: JSON.stringify([]),
        createdAt: now,
        updatedAt: now,
      },
    );

    await logAction({
      targetType: 'call_request',
      action: 'CALL_REQUEST_CREATE',
      actorId: actor.$id,
      actorName: actor.name,
      targetId: doc.$id,
      metadata: { leadId: input.leadId, clientName: input.clientName },
    });

    // Notify all Resume Team Leads that a new call request arrived.
    const resumeTeamLeadIds = resumeTeamLeads.map(lead => lead.$id);
    await createNotificationsForRecipients(databases, resumeTeamLeadIds, {
      type: 'call_request_created',
      title: 'New call request',
      body: `${actor.name} requested a call for ${input.clientName || 'a client'}.`,
      targetType: 'call_request',
      targetId: doc.$id,
    }, new Map(resumeTeamLeads.map(lead => [lead.$id, lead])));

    revalidatePath('/call-requests');
    revalidatePath('/request-calls');
    return JSON.parse(JSON.stringify(doc)) as CallRequest;
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

// ─── List (Resume side) ──────────────────────────────────────────────────────
export async function listCallRequestsAction(searchQuery = '', status = '', owner = '', page = 0) {
  const actor = await getAuthenticatedUserDoc();
  if (!canManageCallRequests(actor)) throw new Error('You are not allowed to view call requests.');
  const { databases } = await createAdminClient();
  const size = 50;
  const queries = [
    status && isValidCallRequestStatus(status) && status !== 'moved_to_marketing'
      ? Query.equal('status', status) : Query.notEqual('status', 'moved_to_marketing'),
    Query.orderDesc('$createdAt'), Query.limit(size), Query.offset(Math.max(0, Math.floor(page)) * size),
  ];
  if (!canAssignCalls(actor)) queries.push(Query.equal('assignedToId', actor.$id));
  else if (owner === 'unassigned') queries.push(Query.isNull('assignedToId'));
  else if (owner === 'assigned') queries.push(Query.isNotNull('assignedToId'));
  else if (owner) queries.push(Query.equal('assignedToId', owner));
  for (const word of searchQuery.trim().split(/\s+/).filter(Boolean)) queries.push(Query.contains('clientName', word));
  try {
    const result = await databases.uncachedReads.listDocuments(DATABASE_ID, COLLECTIONS.CALL_REQUESTS, queries);
    const calls = (result.documents as unknown as CallRequest[]).filter(call => canHandleCall(actor, call));
    // The profile form stores the relationship on the profile. Resolve the entire
    // page in one projection, including legacy links, without a read per call.
    const links = new Map<string, string>();
    const missing = calls.filter(call => !call.resumeProfileId);
    if (missing.length) {
      const profiles = await databases.listDocuments(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, [
        Query.equal('callRequestId', missing.map(call => call.$id)),
        Query.select(['$id', 'callRequestId']), Query.limit(100), Query.orderAsc('$createdAt'),
      ]);
      for (const doc of profiles.documents) if (!links.has(doc.callRequestId)) links.set(doc.callRequestId, doc.$id);
    }
    const rows = calls.map(call => ({ ...call, resumeProfileId: links.get(call.$id) ?? call.resumeProfileId }))
      .sort((a, b) => Number(Boolean(a.assignedToId)) - Number(Boolean(b.assignedToId)));
    return { rows, total: result.total, pageSize: size };
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

// ─── List my own requests (Sales side) ───────────────────────────────────────
export async function listMyCallRequestsAction(searchQuery?: string): Promise<CallRequest[]> {
  const actor = await getAuthenticatedUserDoc();
  const { databases } = await createAdminClient();
  try {
    const queries = [
      Query.equal('requestedById', actor.$id),
      Query.orderDesc('$createdAt'),
    ];

    if (!searchQuery) {
      queries.push(Query.limit(100));
      const response = await databases.listDocuments(
        DATABASE_ID,
        COLLECTIONS.CALL_REQUESTS,
        queries
      );
      return response.documents as unknown as CallRequestDocument[];
    } else {
      const words = searchQuery.trim().split(/\s+/).filter(w => w.length > 0);
      for (const word of words) {
        queries.push(Query.contains('clientName', word));
      }
      queries.push(Query.limit(100));
      const response = await databases.listDocuments(
        DATABASE_ID,
        COLLECTIONS.CALL_REQUESTS,
        queries
      );
      return response.documents as unknown as CallRequestDocument[];
    }
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

// ─── Assignment options (resume users) ───────────────────────────────────────
export async function getCallRequestOptionsAction(): Promise<CallRequestUserOption[]> {
  const actor = await getAuthenticatedUserDoc();
  if (!canAssignCalls(actor)) return [];
  const { databases } = await createAdminClient();
  const users = await listAllDocuments<User>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.USERS,
    // Only resume users are offered; legacy users without a department are sales.
    queries: [Query.equal('department', 'resume'), Query.equal('role', ['agent', 'team_lead', 'senior_tl']),
      Query.select(['$id', 'name', 'email', 'role', 'department', 'isActive'])],
    pageLimit: 100,
    maxPages: 200,
  });
  return users
    .filter((u) => u.isActive !== false && ['agent', 'team_lead', 'senior_tl'].includes(u.role))
    .filter((u) => (u as unknown as { department?: string }).department === 'resume')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => ({ $id: u.$id, name: u.name, email: u.email, role: u.role }));
}

// ─── Assign to a resume user ─────────────────────────────────────────────────
export async function assignCallRequestAction(input: {
  requestId: string;
  assignedToId: string;
  previousOwnerId: string | null;
}) {
  const actor = await getAuthenticatedUserDoc();
  if (!canAssignCalls(actor)) throw new Error('Only Resume leads and leadership can assign calls.');
  const { databases } = await createAdminClient();
  const [request, assignee] = await Promise.all([
    getCallRequestDocument(databases.uncachedReads, input.requestId),
    databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.USERS, input.assignedToId) as unknown as Promise<User>,
  ]);
  if (!canReceiveCall(actor, assignee)) throw new Error('Assignee is unavailable.');
  if ((request.assignedToId ?? null) !== input.previousOwnerId) throw new Error('This call was reassigned. Refresh the queue.');
  const leads = await getResumeTeamLeads(databases.uncachedReads);
  if (actor.role === 'team_lead' && leads.some(lead => lead.$id === request.assignedToId && lead.role === 'senior_tl')) {
    throw new Error('Only a Senior TL or leadership can reassign a Senior TL’s call.');
  }

  try {
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.CALL_REQUESTS, request.$id, {
      assignedToId: assignee.$id,
      assignedToName: assignee.name,
      updatedAt: new Date().toISOString(),
    });

    await logAction({
      targetType: 'call_request',
      action: 'CALL_REQUEST_ASSIGN',
      actorId: actor.$id,
      actorName: actor.name,
      targetId: request.$id,
      metadata: { assignedToId: assignee.$id, assignedToName: assignee.name },
    });

    // Notify the assignee, plus the resume TLs for visibility.
    const resumeTeamLeadIds = leads.map(lead => lead.$id);
    await createNotificationsForRecipients(
      databases,
      [assignee.$id, ...resumeTeamLeadIds],
      {
        type: 'call_request_assigned',
        title: 'Call request assigned',
        body: `${actor.name} assigned a call for ${request.clientName} to ${assignee.name}.`,
        targetType: 'call_request',
        targetId: request.$id,
      },
      new Map([...leads, assignee].map(user => [user.$id, user])),
    );

    revalidatePath('/call-requests');
    return { requestId: request.$id, assignedToId: assignee.$id, assignedToName: assignee.name };
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

// ─── Status change ───────────────────────────────────────────────────────────
export async function updateCallRequestStatusAction(input: {
  requestId: string;
  status: CallRequestStatus;
}) {
  const actor = await getAuthenticatedUserDoc();
  if (!canManageCallRequests(actor)) {
    throw new Error('Only the Resume team can update call status.');
  }
  if (!isValidCallRequestStatus(input.status)) {
    throw new Error('Invalid status.');
  }

  const { databases } = await createAdminClient();
  const request = await getCallRequestDocument(databases.uncachedReads, input.requestId);

  if (!canHandleCall(actor, request)) throw new Error('This call is not assigned to you.');
  const label = STATUS_LABELS[input.status];
  const chat = parseChat(request.chat);
  // Append a system line so the conversation reflects the status change — this
  // is what makes "after close it's sharing in the chatting section" work.
  chat.push({
    id: makeMessageId(chat.length),
    team: 'system',
    senderId: actor.$id,
    senderName: actor.name,
    body: `Status changed to "${label}".`,
    createdAt: new Date().toISOString(),
  });

  try {
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.CALL_REQUESTS, request.$id, {
      status: input.status,
      chat: JSON.stringify(chat),
      updatedAt: new Date().toISOString(),
    });

    await logAction({
      targetType: 'call_request',
      action: 'CALL_REQUEST_STATUS',
      actorId: actor.$id,
      actorName: actor.name,
      targetId: request.$id,
      metadata: { status: input.status, clientName: request.clientName },
    });

    const resumeTeamLeadIds = await getResumeTeamLeadIds(databases);

    // On "Pending Documents", pop a reminder to BOTH sides: the Sales
    // requester (share the missing docs) and the Resume side (assignee + TLs).
    if (input.status === 'pending_documents') {
      const recipients = [
        request.requestedById,
        request.assignedToId ?? null,
        ...resumeTeamLeadIds,
      ];
      await createNotificationsForRecipients(databases, recipients, {
        type: 'call_request_pending_docs',
        title: 'Documents pending',
        body: `${request.clientName}: documents are pending. Please share the required documents / a reminder mail.`,
        targetType: 'call_request',
        targetId: request.$id,
      });
    } else {
      // Every status change still pings the resume TLs for the audit trail.
      await createNotificationsForRecipients(databases, resumeTeamLeadIds, {
        type: 'call_request_status',
        title: 'Call status updated',
        body: `${request.clientName}: status changed to "${label}".`,
        targetType: 'call_request',
        targetId: request.$id,
      });
    }

    revalidatePath('/call-requests');
    revalidatePath('/request-calls');
    revalidatePath('/resume');
    return { requestId: request.$id, status: input.status, message: chat[chat.length - 1] };
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

// ─── Post a chat message (either side) ───────────────────────────────────────
export async function postCallRequestMessageAction(input: {
  requestId: string;
  body: string;
}) {
  const actor = await getAuthenticatedUserDoc();
  const body = input.body.trim();
  if (!body) {
    throw new Error('Message is required.');
  }

  const { databases } = await createAdminClient();
  const request = await getCallRequestDocument(databases.uncachedReads, input.requestId);

  // Only the two legitimate parties may post: the Sales requester who raised
  // the request, or a Resume-side user (assignee / TL / leadership).
  const isRequester = actor.$id === request.requestedById;
  if (!isRequester && !canHandleCall(actor, request)) {
    throw new Error('You are not allowed to post in this chat.');
  }

  // Sender's side: the requester is Sales; everyone else acting on the request
  // is Resume. Leadership posting is tagged by their department where set.
  const dept = (actor as unknown as { department?: string }).department;
  const team: CallRequestChatMessage['team'] =
    isRequester || dept === 'sales' ? 'sales' : 'resume';

  const chat = parseChat(request.chat);
  chat.push({
    id: makeMessageId(chat.length),
    team,
    senderId: actor.$id,
    senderName: actor.name,
    body,
    createdAt: new Date().toISOString(),
  });

  try {
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.CALL_REQUESTS, request.$id, {
      chat: JSON.stringify(chat),
      updatedAt: new Date().toISOString(),
    });

    await logAction({
      targetType: 'call_request',
      action: 'CALL_REQUEST_MESSAGE',
      actorId: actor.$id,
      actorName: actor.name,
      targetId: request.$id,
      metadata: { team, bodyLength: body.length },
    });

    // Notify the other side so their bell + browser popup fires.
    let recipients: Array<string | null>;
    if (team === 'sales') {
      const resumeTeamLeadIds = await getResumeTeamLeadIds(databases);
      recipients = [request.assignedToId ?? null, ...resumeTeamLeadIds];
    } else {
      recipients = [request.requestedById];
    }
    await createNotificationsForRecipients(databases, recipients, {
      type: 'call_request_message',
      title: `New message · ${request.clientName}`,
      body: `${actor.name}: ${truncateBody(body)}`,
      targetType: 'call_request',
      targetId: request.$id,
    });

    revalidatePath('/call-requests');
    revalidatePath('/request-calls');
    return chat[chat.length - 1];
  } catch (error) {
    throw new Error(getAppwriteErrorMessage(error));
  }
}

export async function createProfileFromCallRequestAction(requestId: string) {
  const actor = await getAuthenticatedUserDoc();
  if (!canManageCallRequests(actor)) {
    throw new Error('Only the Resume team can create a profile from call requests.');
  }

  const { databases } = await createAdminClient();
  const request = await getCallRequestDocument(databases.uncachedReads, requestId);

  if (!canHandleCall(actor, request) || request.status !== 'call_done') throw new Error('Complete the assigned call first.');
  const existingId = request.resumeProfileId || await findCallProfile(databases.uncachedReads, request.$id);
  if (existingId) return { $id: existingId };

  const now = new Date().toISOString();
  const profileId = callProfileId(request.$id);
  await scheduleResumeDeadline(profileId, RESUME_PROFILE_STAGES[0], now);
  const createdProfile = await databases.createDocument(
    DATABASE_ID,
    COLLECTIONS.RESUME_PROFILES,
    profileId,
    {
      callRequestId: request.$id,
      leadId: request.leadId ?? null,
      candidateName: request.clientName,
      stage: RESUME_PROFILE_STAGES[0],
      complianceStatus: null,
      movedToMarketing: false,
      assignedToId: request.assignedToId ?? actor.$id,
      assignedToName: request.assignedToName ?? actor.name,
      createdBy: actor.$id,
      createdByName: actor.name,
      createdAt: now,
      stageUpdatedAt: now,
    }
  );

  await linkCallProfile(databases, request.$id, createdProfile.$id);
  const resumeTeamLeadIds = await getResumeTeamLeadIds(databases);
  const recipients = [
    request.assignedToId ?? actor.$id,
    ...resumeTeamLeadIds,
  ];
  await createNotificationsForRecipients(databases, recipients, {
    type: 'resume_profile_created',
    title: 'Sent to Resume Profiles',
    body: `${request.clientName} call completed and moved to Resume Profiles page (Stage: ${RESUME_PROFILE_STAGES[0]}).`,
    targetType: 'resume_profile',
    targetId: createdProfile.$id,
  });


  revalidatePath('/call-requests');
  revalidatePath('/request-calls');
  revalidatePath('/resume');
  
  return { $id: createdProfile.$id };
}
