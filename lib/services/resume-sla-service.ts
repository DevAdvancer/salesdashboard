import { createHash } from 'node:crypto';
import { Query } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { resumeStageName, stageSlaLabel } from '@/lib/constants/resume-sla';
import { createAdminClient } from '@/lib/server/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { createNotificationRecord } from '@/lib/server/notifications';
import type { Deadline } from '@/lib/server/resume-deadline';
import type { User } from '@/lib/types';

function branches(user: User) {
  return new Set([user.primaryBranchId, ...(user.branchIds ?? []), user.branchId].filter(Boolean));
}

// Some older TL accounts have no parent. Never broadcast a candidate's details
// to unrelated teams when the reporting line is ambiguous.
export function slaRecipients(assignedId: string | null, users: User[]) {
  const active = users.filter(u => u.isActive !== false && u.department === 'resume' && u.role !== 'compliance');
  const assigned = active.find(u => u.$id === assignedId);
  const parent = (user?: User) => user?.teamLeadId ? active.find(u => u.$id === user.teamLeadId) : undefined;
  const unique = (role: User['role'], source?: User) => {
    const candidates = active.filter(u => u.role === role);
    const scope = source && branches(source);
    const matches = scope?.size ? candidates.filter(u =>
      !branches(u).size || [...branches(u)].some(id => scope.has(id))) : candidates;
    return matches.length === 1 ? matches[0] : undefined;
  };
  const direct = parent(assigned);
  const tl = assigned?.role === 'team_lead' ? assigned
    : direct?.role === 'team_lead' ? direct : unique('team_lead', assigned);
  const manager = parent(tl);
  const senior = assigned?.role === 'senior_tl' ? assigned
    : direct?.role === 'senior_tl' ? direct
    : manager?.role === 'senior_tl' ? manager : unique('senior_tl', tl ?? assigned);
  return [...new Set([assigned, tl, senior].filter((u): u is User => !!u))];
}

export async function deliverResumeDeadline(job: Deadline) {
  if (Date.now() < job.due) throw new Error('SLA deadline not reached.');
  const { databases } = await createAdminClient({ systemActor: { id: 'resume-sla', name: 'Resume SLA' } });
  const db = databases.uncachedReads;
  const profile = await db.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, job.profileId, [
    Query.select(['$id', 'stage', 'stageUpdatedAt', 'assignedToId', 'candidateName', 'lastAlertStage', 'movedToMarketing']),
  ]).catch(error => {
    if (error?.type === 'document_not_found' || error?.type === 'row_not_found') return null;
    throw error;
  });
  if (!profile || profile.movedToMarketing || resumeStageName(profile.stage) !== job.stage
    || Date.parse(profile.stageUpdatedAt) !== Date.parse(job.startedAt)
    || resumeStageName(profile.lastAlertStage) === job.stage) return;

  const leads = Query.equal('role', ['team_lead', 'senior_tl']);
  const users = await listAllDocuments<User>({
    databases: db, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS,
    queries: [
      Query.equal('department', 'resume'), Query.equal('isActive', true),
      profile.assignedToId ? Query.or([Query.equal('$id', profile.assignedToId), leads]) : leads,
      Query.select(['$id', 'department', 'role', 'teamLeadId', 'branchIds', 'primaryBranchId', 'branchId',
        'isActive', 'notificationsEnabled', 'notificationEmails']),
    ],
  });
  const recipients = slaRecipients(profile.assignedToId, users);
  if (!recipients.length) {
    console.warn('Resume SLA has no active, unambiguous recipients', { profileId: job.profileId });
    return;
  }
  if (!recipients.some(user => user.role === 'team_lead') || !recipients.some(user => user.role === 'senior_tl')) {
    console.warn('Incomplete Resume SLA reporting chain', { profileId: job.profileId });
  }

  await Promise.all(recipients.map(async user => {
    // A unique CRM notification is the durable claim. Only its creator can
    // submit mail, even if the same queue message runs concurrently.
    const key = createHash('sha256').update(JSON.stringify([
      job.profileId, job.stage, Date.parse(job.startedAt), user.$id,
    ])).digest('hex').slice(0, 32);
    try {
      await createNotificationRecord(databases, {
        recipientId: user.$id, type: 'resume_sla_exceeded', targetType: 'resume_profile',
        targetId: job.profileId, title: 'Resume SLA exceeded',
        body: profile.candidateName + ' has exceeded the ' + stageSlaLabel(job.stage) + ' SLA for ' + job.stage + '.',
      }, user, 'sla_' + key);
    } catch (error) {
      const conflict = error as { type?: string; code?: number };
      if (conflict.type !== 'document_already_exists' && conflict.type !== 'row_already_exists') throw error;
    }
  }));

  // A later stage (including a return to this same label) owns its own marker.
  await databases.updateDocuments(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, {
    lastAlertStage: job.stage, lastAlertAt: new Date().toISOString(),
  }, [
    Query.equal('$id', job.profileId), Query.equal('stage', profile.stage),
    Query.equal('stageUpdatedAt', profile.stageUpdatedAt),
  ]);
  databases.clearReadCacheForCollection(COLLECTIONS.RESUME_PROFILES);
}
