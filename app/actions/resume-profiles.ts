'use server';

import { after } from 'next/server';
import { revalidatePath } from 'next/cache';
import { parseResumeData, resumeThreadName } from '@/lib/utils/resume-fields';
import { pendingStallRequest, resumeStageHistory, RESUME_STAGE_REASON_LIMIT, type ResumeStageEvent } from '@/lib/utils/resume-stage-history';
import { resumeCallSource } from '@/lib/utils/resume-call-source';
import { callProfileId, findCallProfile, linkCallProfile } from '@/lib/server/call-profile';
import { canAssignResumeProfiles, canCreateResumeProfile, canHandleCall } from '@/lib/utils/call-assignment';
import { canSelectResumeStage, MARKETING_READY_STAGE, resumeStageName, storedStageNames } from '@/lib/constants/resume-sla';
import { scheduleResumeDeadline } from '@/lib/server/resume-deadline';
import { logAction } from '@/lib/services/audit-service';
import { ID, Query, type Models } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { createNotificationsForRecipients } from '@/lib/server/notifications';
import {
  RESUME_PROFILE_STAGES,
  type CallRequest,
  type ResumeProfile,
  type ResumeProfileStage,
  type User,
} from '@/lib/types';
import { isResumeSide } from '@/lib/utils/resume-helpers';

type ResumeProfileDocument = ResumeProfile & { canReviewStalled?: boolean };
type ResumeDatabase = Awaited<ReturnType<typeof createAdminClient>>['databases'];

function requireStageReason(value?: string) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!reason || reason.length > RESUME_STAGE_REASON_LIMIT) throw new Error(`Enter a reason of 1–${RESUME_STAGE_REASON_LIMIT} characters.`);
  return reason;
}

function stageEvent(actor: User, type: ResumeStageEvent['type'], from: string, to: string, reason: string, at: string): ResumeStageEvent {
  return { id: ID.unique(), type, from, to, reason, actorId: actor.$id, actorName: actor.name || actor.$id, at };
}

async function stallReviewers(databases: ResumeDatabase, assignedToId: string | null | undefined, requesterId: string) {
  const readUser = async (id: string | null | undefined) => {
    if (!id) return null;
    const user = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.USERS, id).catch(error => {
      if (error?.code === 404) return null;
      throw error;
    }) as unknown as User | null;
    return user?.department === 'resume' && user.isActive !== false ? user : null;
  };
  const assigned = await readUser(assignedToId);
  if (!assigned) return [];
  const parent = await readUser(assigned.teamLeadId);
  const lead = assigned.role === 'team_lead' ? assigned : parent?.role === 'team_lead' ? parent : null;
  const seniorCandidate = lead?.$id === assigned.$id ? parent : lead ? await readUser(lead.teamLeadId) : parent;
  // A reviewer must be in the assignment's reporting chain and cannot approve their own request.
  return [lead, seniorCandidate?.role === 'senior_tl' ? seniorCandidate : null]
    .filter((user): user is User => Boolean(user && user.$id !== requesterId));
}

async function saveResumeProfile(databases: ResumeDatabase, doc: Models.Document, updates: Record<string, unknown>) {
  if (!doc.$updatedAt) return databases.updateDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, doc.$id, updates);
  const result = await databases.updateDocuments(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, updates, [
    Query.equal('$id', doc.$id), Query.equal('$updatedAt', doc.$updatedAt),
  ]);
  if (result.documents.length !== 1) throw new Error('This profile changed. Refresh and try again.');
  databases.clearReadCacheForCollection(COLLECTIONS.RESUME_PROFILES);
  return result.documents[0];
}

function inMarketing(profile: Record<string, unknown>) {
  return profile.movedToMarketing === true || (typeof profile.stage === 'string' && resumeStageName(profile.stage) === 'Marketing');
}

function assertOutsideMarketing(profile: Parameters<typeof inMarketing>[0]) {
  if (inMarketing(profile)) throw new Error('Profiles in Marketing are read-only.');
}

function visibleProfile(doc: unknown, actor: Pick<User, 'role' | '$id'>): ResumeProfileDocument {
  const row = doc as ResumeProfileDocument;
  const profile = { ...row, stage: resumeStageName(row.stage) };
  if (actor.role === 'admin' || !profile.complianceApprovedById || profile.complianceApprovedById === actor.$id) return profile;
  return { ...profile, complianceApprovedById: null };
}

// Keep the profile write on the request path. Delivery is best-effort and
// must not make a committed change appear to have failed.
function notifyAfterSave(send: () => Promise<void>) {
  after(async () => {
    try { await send(); }
    catch { console.error('Resume notification delivery failed'); }
  });
}

function notifyResumeStageChange(
  databases: Awaited<ReturnType<typeof createAdminClient>>['databases'],
  profile: Pick<ResumeProfile, '$id' | 'assignedToId' | 'candidateName' | 'data'>,
  body: string,
) {
  notifyAfterSave(async () => {
    await createNotificationsForRecipients(
      databases,
      [profile.assignedToId],
      {
        title: 'Resume Profile Stage Updated',
        body,
        targetId: profile.$id,
        targetType: 'resume_profile',
        type: 'resume_stage_updated',
        candidateName: resumeThreadName(profile),
      },
    );
  });
}

/**
 * Returns options for initializing and assigning Resume Profiles:
 * - callRequests: Call requests that are marked 'call_done'.
 * - assignableUsers: Active Resume team members (agents & team leads).
 */
export async function getResumeProfileOptionsAction() {
  try {
    const actor = await getAuthenticatedUserDoc();
    if (!actor || !canCreateResumeProfile(actor)) {
      return { callRequests: [], assignableUsers: [] };
    }

    const { databases } = await createAdminClient();

    const canAssign = canAssignResumeProfiles(actor);
    const [callRequests, users] = await Promise.all([
      listAllDocuments<CallRequest & { $id: string }>({
        databases,
        databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.CALL_REQUESTS,
        queries: [Query.equal('status', 'call_done'), Query.isNull('resumeProfileId'),
          Query.select(['$id', 'clientName', 'assignedToId', 'leadId', 'requestedByName', 'createdAt'])],
        pageLimit: 100,
        maxPages: 10,
      }).catch(() => [] as (CallRequest & { $id: string })[]),
      canAssign ? listAllDocuments<User>({
        databases,
        databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.USERS,
        queries: [Query.equal('isActive', true), Query.equal('department', 'resume'),
        Query.equal('role', ['agent', 'team_lead', 'senior_tl']), Query.select(['$id', 'name', 'email', 'role', 'department'])],
        pageLimit: 100,
        maxPages: 10,
      }).catch(() => [] as User[]) : [actor],
    ]);

    const sortedCallRequests = [...callRequests].sort(
      (a, b) =>
        new Date(b.createdAt || (b as any).$createdAt || 0).getTime() -
        new Date(a.createdAt || (a as any).$createdAt || 0).getTime(),
    );

    const assignableUsers = users
      .filter((u) => (u as unknown as { department?: string }).department === 'resume')
      .filter((u) => u.role === 'agent' || u.role === 'team_lead' || u.role === 'senior_tl')
      .map((u) => ({
        $id: u.$id,
        name: u.name,
        email: u.email,
      }));

    return { callRequests: sortedCallRequests, assignableUsers };
  } catch (error) {
    console.error('getResumeProfileOptionsAction error:', error);
    return { callRequests: [], assignableUsers: [] };
  }
}

export async function getResumeAssignableUsersAction() {
  try {
    const actor = await getAuthenticatedUserDoc();
    if (!actor || !isResumeSide(actor)) {
      return { assignableUsers: [] };
    }

    const { databases } = await createAdminClient();

    const users = await listAllDocuments<User>({
      databases,
      databaseId: DATABASE_ID,
      collectionId: COLLECTIONS.USERS,
      queries: [Query.equal('isActive', true), Query.equal('department', 'resume'),
        Query.equal('role', ['agent', 'team_lead', 'senior_tl']), Query.select(['$id', 'name', 'email', 'role', 'department'])],
      pageLimit: 100,
      maxPages: 10,
    }).catch(() => [] as User[]);

    const assignableUsers = users
      .filter((u) => (u as unknown as { department?: string }).department === 'resume')
      .filter((u) => u.role === 'agent' || u.role === 'team_lead' || u.role === 'senior_tl')
      .map((u) => ({
        $id: u.$id,
        name: u.name,
        email: u.email,
      }));

    return { assignableUsers };
  } catch (error) {
    console.error('getResumeAssignableUsersAction error:', error);
    return { assignableUsers: [] };
  }
}

/**
 * List all Resume Profiles visible to the current actor.
 * - Resume agents only see profiles assigned to them.
 * - Resume TLs, admins, developers, monitors, operations see all profiles.
 */
export interface ListResumeProfilesOptions {
  search?: string;
  stage?: string;
  assignedToId?: string;
  page?: number;
  limit?: number;
}

export async function listResumeProfilesAction(
  options: ListResumeProfilesOptions = {}
): Promise<{ documents: ResumeProfileDocument[]; total: number }> {
  try {
    const actor = await getAuthenticatedUserDoc();
    if (!actor || !isResumeSide(actor)) {
      return { documents: [], total: 0 };
    }

    const { databases } = await createAdminClient();
    const dept = (actor as unknown as { department?: string }).department;
    const queries: string[] = [];

    if (actor.role === 'agent' && dept === 'resume') {
      queries.push(Query.equal('assignedToId', actor.$id));
    } else if (options.assignedToId && options.assignedToId !== 'all') {
      if (options.assignedToId === 'unassigned') {
        queries.push(Query.isNull('assignedToId'));
      } else {
        queries.push(Query.equal('assignedToId', options.assignedToId));
      }
    }

    queries.push(Query.or([Query.equal('movedToMarketing', false), Query.isNull('movedToMarketing')]));
    if (options.stage && options.stage !== 'all') {
      const label = resumeStageName(options.stage);
      const stage = RESUME_PROFILE_STAGES.find(name => name === label);
      queries.push(Query.equal('stage', stage ? storedStageNames(stage) : options.stage));
    } else {
      // By default, exclude profiles that have been moved to Marketing
      queries.push(Query.notEqual('stage', '4. Marketing'));
      queries.push(Query.notEqual('stage', 'Marketing'));
    }

    if (options.search) {
      const words = options.search.trim().split(/\s+/).filter(w => w.length > 0);
      for (const word of words) {
        queries.push(Query.contains('candidateName', word));
      }
    }

    queries.push(Query.orderDesc('stageUpdatedAt'));

    const limit = options.limit || 50;
    const page = options.page || 1;
    queries.push(Query.limit(limit));
    queries.push(Query.offset((page - 1) * limit));

    const response = await databases.listDocuments(
      DATABASE_ID,
      COLLECTIONS.RESUME_PROFILES,
      queries
    );

    return {
      documents: response.documents.map(doc => visibleProfile(doc, actor)),
      total: response.total,
    };
  } catch (error) {
    console.error('listResumeProfilesAction error:', error);
    return { documents: [], total: 0 };
  }
}

/**
 * Get stats for the Resume Dashboard.
 */
export async function getResumeDashboardStatsAction() {
  try {
    const actor = await getAuthenticatedUserDoc();
    if (!actor || !isResumeSide(actor)) {
      return { totalTeamMembers: 0, resumesReviewed: 0, inProgress: 0, thisWeek: 0 };
    }

    const { databases } = await createAdminClient();

    // Fetch team members count
    const usersRes = await databases.listDocuments(
      DATABASE_ID,
      COLLECTIONS.USERS,
      [
        Query.equal('department', 'resume'),
        Query.equal('isActive', true),
        Query.limit(1)
      ]
    );

    // Include profiles moved through the current workflow and legacy Marketing records.
    const reviewedRes = await databases.listDocuments(
      DATABASE_ID,
      COLLECTIONS.RESUME_PROFILES,
      [
        Query.or([Query.equal('movedToMarketing', true), Query.equal('stage', ['Marketing', '4. Marketing'])]),
        Query.limit(1)
      ]
    );

    // Fetch in progress resumes
    const inProgressRes = await databases.listDocuments(
      DATABASE_ID,
      COLLECTIONS.RESUME_PROFILES,
      [
        Query.equal('stage', RESUME_PROFILE_STAGES.flatMap(storedStageNames)),
        Query.or([Query.equal('movedToMarketing', false), Query.isNull('movedToMarketing')]),
        Query.limit(1)
      ]
    );

    // Fetch this week's resumes
    const now = new Date();
    const startOfWeek = new Date(now.setDate(now.getDate() - now.getDay()));
    startOfWeek.setHours(0, 0, 0, 0);

    const thisWeekRes = await databases.listDocuments(
      DATABASE_ID,
      COLLECTIONS.RESUME_PROFILES,
      [
        Query.greaterThanEqual('$createdAt', startOfWeek.toISOString()),
        Query.limit(1)
      ]
    );

    return {
      totalTeamMembers: usersRes.total,
      resumesReviewed: reviewedRes.total,
      inProgress: inProgressRes.total,
      thisWeek: thisWeekRes.total,
    };
  } catch (error) {
    console.error('getResumeDashboardStatsAction error:', error);
    return { totalTeamMembers: 0, resumesReviewed: 0, inProgress: 0, thisWeek: 0 };
  }
}

/**
 * Get a single Resume Profile by ID.
 */
export async function getResumeProfileByIdAction(id: string): Promise<ResumeProfileDocument | null> {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || !isResumeSide(actor)) {
    return null;
  }

  try {
    const { databases } = await createAdminClient();
    const doc = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);
    if (actor.role === 'agent' && doc.assignedToId !== actor.$id) return null;
    const profile = visibleProfile(doc, actor);
    const pending = pendingStallRequest(resumeStageHistory(profile.data));
    if (pending && actor.department === 'resume' && ['team_lead', 'senior_tl'].includes(actor.role)) {
      const reviewers = await stallReviewers(databases, profile.assignedToId, pending.actorId);
      return { ...profile, canReviewStalled: reviewers.some(reviewer => reviewer.$id === actor.$id) };
    }
    return profile;
  } catch {
    return null;
  }
}

export interface CreateResumeProfileInput {
  callRequestId?: string | null;
  leadId?: string | null;
  candidateName: string;
  stage?: ResumeProfileStage | string;
  assignedToId?: string | null;
  assignedToName?: string | null;
  data?: Record<string, any>; // Will be serialized into the JSON blob
}

export interface UpdateResumeProfileInput extends Partial<CreateResumeProfileInput> {
  $id: string;
}

/**
 * Create a new Resume Profile.
 */
export async function createResumeProfileAction(input: CreateResumeProfileInput): Promise<ResumeProfileDocument> {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || !canCreateResumeProfile(actor)) {
    throw new Error('Not authorized to create resume profiles');
  }
  const canAssign = canAssignResumeProfiles(actor);

  if (!input.candidateName?.trim()) {
    throw new Error('Candidate Name is required');
  }

  const { databases } = await createAdminClient();
  const now = new Date().toISOString();
  const stage = RESUME_PROFILE_STAGES[0];

  const call = input.callRequestId
    ? await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.CALL_REQUESTS, input.callRequestId)
    : null;
  if (call) {
    if (!canHandleCall(actor, { assignedToId: call.assignedToId })) throw new Error('You are not allowed to use this call.');
    if (call.status !== 'call_done') throw new Error('Complete the call before creating a profile.');
    if (call.resumeProfileId || await findCallProfile(databases.uncachedReads, call.$id)) {
      throw new Error('This call already has a profile. Open it from Calls.');
    }
  }

  const docData: Record<string, unknown> = {
    callRequestId: input.callRequestId ?? null,
    leadId: call ? (resumeCallSource(call.leadId) === 'sales' ? call.leadId : null) : input.leadId ?? null,
    candidateName: input.candidateName.trim(),
    stage,
    assignedToId: canAssign ? (input.assignedToId ?? null) : actor.$id,
    assignedToName: canAssign ? (input.assignedToName ?? null) : actor.name,
    createdBy: actor.$id,
    createdByName: actor.name,
    createdAt: now,
    updatedAt: now,
    stageUpdatedAt: now,
    movedToMarketing: false,
    complianceStatus: null,
    data: JSON.stringify({ ...input.data, stageHistory: [], resumeThreadName: call?.clientName ?? input.candidateName.trim(),
      assignedAt: (!canAssign || input.assignedToId) ? now : null, deliveredAt: null }),
  };

  const profileId = call ? callProfileId(call.$id) : ID.unique();
  await scheduleResumeDeadline(profileId, stage, now);
  const created = await databases.createDocument(
    DATABASE_ID,
    COLLECTIONS.RESUME_PROFILES,
    profileId,
    docData,
  );
  if (call) {
    await linkCallProfile(databases, call.$id, created.$id);
    revalidatePath('/call-requests');
  }

  await logAction({
    targetType: 'resume_profile',
    action: 'resume_profile.created',
    actorId: actor.$id,
    actorName: actor.name,
    targetId: created.$id,
    metadata: { candidateName: input.candidateName, stage },
  });

  notifyAfterSave(() => createNotificationsForRecipients(databases, [created.assignedToId], {
    title: 'New Resume Profile Created',
    body: `${actor.name} created a resume profile for ${input.candidateName} (${stage}).`,
    targetId: created.$id,
    targetType: 'resume_profile',
    type: 'resume_profile_created',
    candidateName: resumeThreadName(visibleProfile(created, actor)),
  }));

  revalidatePath('/resume');
  return visibleProfile(created, actor);
}

export interface UpdateResumeProfileInput extends Partial<CreateResumeProfileInput> {
  $id: string;
  stageReason?: string;
}

/**
 * Update an existing Resume Profile.
 */
export async function updateResumeProfileAction(input: UpdateResumeProfileInput): Promise<ResumeProfileDocument> {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || !canCreateResumeProfile(actor)) {
    throw new Error('Not authorized to update resume profiles');
  }

  const { databases } = await createAdminClient();
  const existing = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, input.$id);
  if (actor.role === 'agent' && existing.assignedToId !== actor.$id) throw new Error('This profile is not assigned to you.');
  assertOutsideMarketing(existing);
  if (existing.complianceStatus === 'pending') throw new Error('This profile is awaiting approval.');

  const canAssign = canAssignResumeProfiles(actor);

  if (
    (input.assignedToId !== undefined && input.assignedToId !== existing.assignedToId) ||
    (input.assignedToName !== undefined && input.assignedToName !== existing.assignedToName)
  ) {
    if (!canAssign) {
      throw new Error('Only Team Leads, Senior TLs, and Admins can assign or reassign resume profiles.');
    }
  }

  const updates: Record<string, unknown> = {
    updatedAt: new Date().toISOString(),
  };

  const fields: (keyof CreateResumeProfileInput)[] = [
    'leadId',
    'candidateName',
    'assignedToId',
    'assignedToName',
  ];

  for (const field of fields) {
    if (input[field] !== undefined) {
      const val = input[field];
      updates[field] = typeof val === 'string' ? val.trim() || null : val ?? null;
    }
  }

  const previousData = parseResumeData(existing.data);
  const history = resumeStageHistory(existing.data);
  const from = resumeStageName(existing.stage);
  const stageChanged = input.stage !== undefined && input.stage !== from;
  const assignedChanged = input.assignedToId !== undefined && updates.assignedToId !== existing.assignedToId;
  if ((stageChanged || assignedChanged) && pendingStallRequest(history)) {
    throw new Error('Resolve the pending Stalled request before changing the stage or assignment.');
  }
  let reviewers: User[] = [];
  const requestingStall = stageChanged && input.stage === 'Stalled';
  if (stageChanged) {
    const selectedStage = RESUME_PROFILE_STAGES.find(value => value === input.stage);
    if (!selectedStage) throw new Error('Invalid resume stage.');
    if (!canSelectResumeStage(existing.stage, selectedStage, existing.complianceStatus === 'approved')) {
      throw new Error('Compliance approval is required to change to this stage.');
    }
    const reason = requireStageReason(input.stageReason);
    const startedAt = String(updates.updatedAt);
    if (requestingStall) {
      reviewers = await stallReviewers(databases, (assignedChanged ? updates.assignedToId : existing.assignedToId) as string | null, actor.$id);
      if (!reviewers.length) throw new Error('Assign this profile to a team with an eligible Team Lead or Senior TL reviewer.');
      history.push(stageEvent(actor, 'stall_requested', from, selectedStage, reason, startedAt));
    } else {
      await scheduleResumeDeadline(input.$id, selectedStage, startedAt);
      history.push(stageEvent(actor, 'changed', from, selectedStage, reason, startedAt));
      updates.stage = selectedStage;
      updates.stageUpdatedAt = startedAt;
      updates.lastAlertStage = null;
      updates.lastAlertAt = null;
    }
  }
  if (input.data !== undefined || assignedChanged || input.candidateName !== undefined || stageChanged) {
    updates.data = JSON.stringify({
      ...previousData,
      ...input.data,
      stageHistory: history,
      resumeThreadName: resumeThreadName(visibleProfile(existing, actor)),
      assignedAt: assignedChanged ? (updates.assignedToId ? updates.updatedAt : null) : previousData.assignedAt,
      deliveredAt: previousData.deliveredAt ?? (input.stage === 'Sent' && resumeStageName(existing.stage) !== 'Sent'
        ? updates.updatedAt : undefined),
    });
  }

  const updated = await saveResumeProfile(databases, existing, updates);

  await logAction({
    targetType: 'resume_profile',
    action: 'resume_profile.updated',
    actorId: actor.$id,
    actorName: actor.name,
    targetId: input.$id,
    metadata: { stageChanged: Boolean(updates.stage), stageReason: input.stageReason, oldStage: existing.stage, newStage: updates.stage },
  });

  if (requestingStall) {
    notifyAfterSave(() => createNotificationsForRecipients(databases, reviewers.map(reviewer => reviewer.$id), {
      title: 'Stalled request awaiting review',
      body: `${actor.name} asked to move ${updated.candidateName} to Stalled. Open the profile to review the reason.`,
      targetId: input.$id, targetType: 'resume_profile', type: 'resume_stall_review',
      candidateName: resumeThreadName(visibleProfile(updated, actor)),
    }, new Map(reviewers.map(reviewer => [reviewer.$id, reviewer]))));
  } else if (stageChanged) {
    notifyResumeStageChange(databases, visibleProfile(updated, actor),
      `${actor.name} moved ${updated.candidateName} from "${resumeStageName(existing.stage)}" to "${updated.stage}".`);
  }

  revalidatePath('/resume');
  return visibleProfile(updated, actor);
}

export async function reviewResumeStallAction(id: string, requestId: string, decision: 'approved' | 'rejected', note: string) {
  const actor = await getAuthenticatedUserDoc();
  if (actor.department !== 'resume' || !['team_lead', 'senior_tl'].includes(actor.role)) {
    throw new Error('Only the reporting Team Lead or Senior TL can review a Stalled request.');
  }
  if (decision !== 'approved' && decision !== 'rejected') throw new Error('Invalid review decision.');
  const { databases } = await createAdminClient();
  const existing = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);
  assertOutsideMarketing(existing);
  const history = resumeStageHistory(existing.data);
  const request = pendingStallRequest(history);
  if (!request || request.id !== requestId || request.from !== resumeStageName(existing.stage)) {
    throw new Error('This Stalled request is no longer pending. Refresh the profile.');
  }
  const reviewers = await stallReviewers(databases, existing.assignedToId, request.actorId);
  if (!reviewers.some(reviewer => reviewer.$id === actor.$id)) throw new Error('You are not eligible to review this request.');
  const reason = requireStageReason(note);
  const now = new Date().toISOString();
  const approved = decision === 'approved';
  history.push({ ...stageEvent(actor, approved ? 'stall_approved' : 'stall_rejected',
    request.from, 'Stalled', reason, now), requestId });
  const updated = await saveResumeProfile(databases, existing, {
    updatedAt: now,
    data: JSON.stringify({ ...parseResumeData(existing.data), stageHistory: history }),
    ...(approved ? { stage: 'Stalled', stageUpdatedAt: now, lastAlertStage: null, lastAlertAt: null } : {}),
  });
  notifyResumeStageChange(databases, visibleProfile(updated, actor),
    `${actor.name} ${decision} the Stalled request for ${updated.candidateName}.`);
  revalidatePath('/resume');
  revalidatePath(`/resume/${id}`);
  return visibleProfile(updated, actor);
}

/**
 * Delete a Resume Profile.
 */
export async function deleteResumeProfileAction(id: string): Promise<void> {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || !isResumeSide(actor)) {
    throw new Error('Not authorized to delete resume profiles');
  }

  if (actor.role !== 'admin' && actor.role !== 'developer' && actor.role !== 'team_lead' && actor.role !== 'senior_tl') {
    throw new Error('Only team leads, senior TLs, developers, and admins can delete resume profiles');
  }

  const { databases } = await createAdminClient();
  const profile = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);
  assertOutsideMarketing(profile);
  await databases.deleteDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);
  if (profile.callRequestId) {
    await linkCallProfile(databases, profile.callRequestId, null);
    revalidatePath('/call-requests');
  }

  await logAction({
    targetType: 'resume_profile',
    action: 'resume_profile.deleted',
    actorId: actor.$id,
    actorName: actor.name,
    targetId: id,
  });

  revalidatePath('/resume');
}

/**
 * Promote a Resume Profile to the Marketing page.
 *
 * Mirrors how closing a lead surfaces it on the Client page: no new record is
 * created, we just flip a flag (`movedToMarketing`) that the Marketing view
 * filters on. Only approved profiles at the candidate/client review stage can move.
 * Repeated submissions are idempotent.
 */
export async function moveResumeProfileToMarketingAction(id: string, stageReason?: string): Promise<ResumeProfileDocument> {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || !canCreateResumeProfile(actor)) {
    throw new Error('Not authorized to move resume profiles to marketing');
  }

  const { databases } = await createAdminClient();
  const existing = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);
  if (actor.role === 'agent' && existing.assignedToId !== actor.$id) throw new Error('This profile is not assigned to you.');

  if (inMarketing(existing)) {
    return visibleProfile(existing, actor);
  }

  if (existing.complianceStatus !== 'approved' || resumeStageName(existing.stage) !== MARKETING_READY_STAGE) {
    throw new Error('Marketing requires Compliance approval and the Modification/Approval stage.');
  }

  const history = resumeStageHistory(existing.data);
  if (pendingStallRequest(history)) throw new Error('Resolve the pending Stalled request before moving to Marketing.');
  const now = new Date().toISOString();
  history.push(stageEvent(actor, 'changed', resumeStageName(existing.stage), 'Marketing', requireStageReason(stageReason), now));
  const updated = await saveResumeProfile(databases, existing, {
    movedToMarketing: true, marketingMovedAt: now, updatedAt: now,
    data: JSON.stringify({ ...parseResumeData(existing.data), stageHistory: history }),
  });

  await logAction({
    targetType: 'resume_profile',
    action: 'resume_profile.moved_to_marketing',
    actorId: actor.$id,
    actorName: actor.name,
    targetId: id,
    metadata: { candidateName: existing.candidateName },
  });

  notifyAfterSave(() => createNotificationsForRecipients(databases, [existing.assignedToId], {
    title: 'Resume Profile Moved to Marketing',
    body: `${actor.name} moved ${existing.candidateName} to Marketing.`,
    targetId: id,
    targetType: 'resume_profile',
    type: 'resume_moved_to_marketing',
    candidateName: resumeThreadName(visibleProfile(existing, actor)),
  }));

  revalidatePath('/resume');
  revalidatePath('/resume-marketing');
  return visibleProfile(updated, actor);
}

/**
 * List Resume Profiles that have been moved to Marketing.
 *
 * Same scoping as listResumeProfilesAction: resume agents see only profiles
 * assigned to them; resume TLs and leadership see all. Only rows where
 * `movedToMarketing` is true are returned.
 */
export async function listMarketingProfilesAction(): Promise<ResumeProfileDocument[]> {
  try {
    const actor = await getAuthenticatedUserDoc();
    if (!actor || !isResumeSide(actor)) {
      return [];
    }

    const { databases } = await createAdminClient();
    const dept = (actor as unknown as { department?: string }).department;
    const queries: string[] = [Query.equal('movedToMarketing', true)];

    if (actor.role === 'agent' && dept === 'resume') {
      queries.push(Query.equal('assignedToId', actor.$id));
    }

    const docs = await listAllDocuments<ResumeProfileDocument>({
      databases,
      databaseId: DATABASE_ID,
      collectionId: COLLECTIONS.RESUME_PROFILES,
      queries,
      pageLimit: 100,
      maxPages: 50,
    });

    return docs.map(doc => visibleProfile(doc, actor)).sort(
      (a, b) =>
        new Date(b.marketingMovedAt || b.updatedAt || (b as any).$createdAt || 0).getTime() -
        new Date(a.marketingMovedAt || a.updatedAt || (a as any).$createdAt || 0).getTime(),
    );
  } catch (error) {
    console.error('listMarketingProfilesAction error:', error);
    return [];
  }
}

export async function updateComplianceNotesAction(
  id: string,
  notes: string
): Promise<ResumeProfileDocument> {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || (actor.role !== 'compliance' && actor.role !== 'admin' && actor.role !== 'developer')) {
    throw new Error('Only compliance users or admins can update notes');
  }

  const { databases } = await createAdminClient();
  const existing = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);
  
  assertOutsideMarketing(existing);
  if (existing.complianceStatus !== 'pending') throw new Error('There is no active review.');
  const updated = await saveResumeProfile(databases, existing, {
    data: JSON.stringify({ ...parseResumeData(existing.data), remarks: notes }),
    updatedAt: new Date().toISOString(),
  });

  // Send notification
  notifyAfterSave(async () => {
    const recipientIds = new Set<string>();
    if (existing.assignedToId && existing.assignedToId !== actor.$id) recipientIds.add(existing.assignedToId);

    if (recipientIds.size > 0) {
      await createNotificationsForRecipients(
        databases,
        Array.from(recipientIds),
        {
          title: 'Compliance added notes',
          body: `Compliance added notes to ${existing.candidateName}'s resume profile.`,
          targetId: id,
          targetType: 'resume_profile',
          type: 'compliance_notes_updated',
          candidateName: resumeThreadName(visibleProfile(existing, actor)),
        }
      );
    }
  });

  return visibleProfile(updated, actor);
}

export async function submitResumeForApprovalAction(id: string, stageReason?: string): Promise<ResumeProfileDocument> {
  const actor = await getAuthenticatedUserDoc();
  if (!canCreateResumeProfile(actor)) throw new Error('You cannot submit this profile.');
  const { databases } = await createAdminClient();
  const existing = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);
  if (actor.role === 'agent' && actor.$id !== existing.assignedToId) {
    throw new Error('You cannot submit this profile.');
  }
  assertOutsideMarketing(existing);
  if (existing.complianceStatus === 'pending') return visibleProfile(existing, actor);
  if (existing.complianceStatus === 'approved') throw new Error('This profile is already approved.');

  const history = resumeStageHistory(existing.data);
  if (pendingStallRequest(history)) throw new Error('Resolve the pending Stalled request before submitting for Compliance.');
  const now = new Date().toISOString();
  history.push(stageEvent(actor, 'changed', resumeStageName(existing.stage), 'Approval', requireStageReason(stageReason), now));
  await scheduleResumeDeadline(id, 'Approval', now);
  const updated = await saveResumeProfile(databases, existing, {
    stage: 'Approval', stageUpdatedAt: now, updatedAt: now, complianceStatus: 'pending',
    complianceApprovedAt: null, complianceApprovedById: null, lastAlertStage: null, lastAlertAt: null,
    data: JSON.stringify({ ...parseResumeData(existing.data), stageHistory: history }),
  });
  notifyResumeStageChange(databases, visibleProfile(updated, actor),
    `${actor.name} submitted ${updated.candidateName} for Compliance approval.`);
  revalidatePath('/compliance-dashboard');
  revalidatePath('/resume');
  return visibleProfile(updated, actor);
}

export async function updateComplianceStatusAction(
  id: string,
  status: 'approved' | 'rejected'
): Promise<ResumeProfileDocument> {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || (actor.role !== 'compliance' && actor.role !== 'admin' && actor.role !== 'developer')) {
    throw new Error('Only compliance users or admins can update compliance status');
  }

  const { databases } = await createAdminClient();
  const existing = await databases.uncachedReads.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, id);

  assertOutsideMarketing(existing);
  if (status !== 'approved' && status !== 'rejected') throw new Error('Invalid compliance decision.');
  if (existing.complianceStatus === status) {
    return visibleProfile(existing, actor);
  }

  if (!existing.complianceStatus) throw new Error('Send this profile for approval before recording a decision.');
  if (existing.complianceStatus !== 'pending') {
    throw new Error('This review was already completed. Reload the profile to view the decision.');
  }
  const now = new Date().toISOString();
  const updated = await saveResumeProfile(databases, existing, {
    complianceStatus: status,
    complianceApprovedAt: status === 'approved' ? now : null,
    complianceApprovedById: status === 'approved' ? actor.$id : null,
    updatedAt: now,
  });

  revalidatePath('/compliance-dashboard');
  notifyAfterSave(async () => {
    const recipientIds = new Set<string>();
    if (existing.assignedToId && existing.assignedToId !== actor.$id) recipientIds.add(existing.assignedToId);

    if (recipientIds.size > 0) {
      await createNotificationsForRecipients(
        databases,
        Array.from(recipientIds),
        {
          title: `Resume Profile ${status === 'approved' ? 'Approved' : 'Rejected'}`,
          body: `Compliance has ${status} the resume profile for ${existing.candidateName}.`,
          targetId: id,
          targetType: 'resume_profile',
          type: `compliance_status_${status}`,
          candidateName: resumeThreadName(visibleProfile(existing, actor)),
        }
      );
    }
  });

  return visibleProfile(updated, actor);
}
