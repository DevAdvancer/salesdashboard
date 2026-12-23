import { createHash } from 'node:crypto';
import { Query } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { resumeThreadName } from '@/lib/utils/resume-fields';
import { resumeStageName, stageSlaLabel } from '@/lib/constants/resume-sla';
import { createAdminClient } from '@/lib/server/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { createNotificationRecord } from '@/lib/server/notifications';
import type { Deadline } from '@/lib/server/resume-deadline';
import type { User } from '@/lib/types';

export async function deliverResumeDeadline(job: Deadline) {
  if (Date.now() < job.due) throw new Error('SLA deadline not reached.');
  const { databases } = await createAdminClient({ systemActor: { id: 'resume-sla', name: 'Resume SLA' } });
  const db = databases.uncachedReads;
  const profile = await db.getDocument(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, job.profileId, [
    Query.select(['$id', 'stage', 'stageUpdatedAt', 'assignedToId', 'candidateName', 'data', 'lastAlertStage', 'movedToMarketing']),
  ]).catch(error => {
    if (error?.type === 'document_not_found' || error?.type === 'row_not_found') return null;
    throw error;
  });
  if (!profile || profile.movedToMarketing || resumeStageName(profile.stage) !== job.stage
    || Date.parse(profile.stageUpdatedAt) !== Date.parse(job.startedAt)
    || resumeStageName(profile.lastAlertStage) === job.stage) return;

  if (!profile.assignedToId) return;
  const users = await listAllDocuments<User>({
    databases: db, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS,
    queries: [
      Query.equal('department', 'resume'), Query.equal('isActive', true),
      Query.equal('$id', profile.assignedToId),
      Query.select(['$id', 'department', 'role', 'teamLeadId', 'branchIds', 'primaryBranchId', 'branchId',
        'isActive', 'notificationsEnabled', 'notificationEmails']),
    ],
  });
  const recipients = users.filter(user => user.$id === profile.assignedToId && user.department === 'resume' && user.isActive !== false);
  if (!recipients.length) {
    console.warn('Resume SLA has no active, unambiguous recipients', { profileId: job.profileId });
    return;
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
        candidateName: resumeThreadName({ candidateName: profile.candidateName, data: profile.data }),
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
