import { createHash } from 'node:crypto';
import { Query } from 'node-appwrite';
import { getAttendanceDoc, getEtDateKey, upsertAttendanceDoc } from './shared';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import type { AttendanceRecord, User } from '@/lib/types';
import { attendanceGateApplies } from '@/lib/utils/crm-access-policy';
import type { createAdminClient } from '@/lib/server/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { createNotificationRecord } from '@/lib/server/notifications';

type AttendanceDatabase = Awaited<ReturnType<typeof createAdminClient>>['databases'];

function isDuplicateDocument(error: { type?: string } | null) {
  return error?.type === 'document_already_exists' || error?.type === 'row_already_exists';
}

export async function notifyResumeTeamAbsences(databases: AttendanceDatabase, actor: User, now: Date) {
  const dateKey = getEtDateKey(now);
  const result = { dateKey, teamLeadAbsentNotified: 0, agentAbsentNotified: 0, agentEscalated: 0 };
  if (!attendanceGateApplies(now)) return result;

  const db = databases.uncachedReads;
  const leadership = await listAllDocuments<User>({
    databases: db, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS, requireComplete: true,
    queries: [Query.equal('department', 'resume'), Query.equal('role', ['team_lead', 'senior_tl']),
      Query.select(['$id', 'role', 'teamLeadId', 'name', 'department',
        'isActive', 'notificationsEnabled', 'notificationEmails'])],
  });
  const activeLeadership = leadership.filter(user => user.isActive !== false);
  const seniors = new Map(activeLeadership.filter(user => user.role === 'senior_tl').map(user => [user.$id, user]));
  const leads = activeLeadership.filter(lead => lead.role === 'team_lead'
    && (actor.role !== 'senior_tl' || lead.teamLeadId === actor.$id)
    && (actor.role !== 'team_lead' || lead.$id === actor.$id));
  if (!leads.length) return result;

  const teamIds = leads.map(lead => lead.$id);
  const [agents, records] = await Promise.all([
    listAllDocuments<User>({
      databases: db, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS, requireComplete: true,
      queries: [Query.equal('department', 'resume'), Query.equal('role', ['agent', 'lead_generation']),
        Query.equal('teamLeadId', teamIds), Query.select(['$id', 'name', 'teamLeadId', 'isActive'])],
    }),
    listAllDocuments<AttendanceRecord>({
      databases: db, databaseId: DATABASE_ID, collectionId: COLLECTIONS.ATTENDANCE, requireComplete: true,
      queries: [Query.equal('dateKey', dateKey),
        Query.select(['$id', 'userId', 'teamLeadId', 'present', 'absentNotifiedAt'])],
    }),
  ]);
  const attendance = new Map(records.map(record => [record.userId, record]));
  for (const lead of leads) {
    const senior = seniors.get(lead.teamLeadId ?? '');
    const leadAbsent = attendance.get(lead.$id)?.present !== true;
    const absentAgents = agents.filter(agent => agent.isActive !== false && agent.teamLeadId === lead.$id
      && attendance.get(agent.$id)?.present !== true);
    if (!leadAbsent && !absentAgents.length) continue;

    // TL, Senior TL and admin page loads can race. Appwrite's unique document
    // ID lets just one of them send the team's absence notice for the day.
    const key = createHash('sha256').update(JSON.stringify([dateKey, lead.$id, senior?.$id])).digest('hex').slice(0, 32);
    const notice = senior ? await createNotificationRecord(databases, {
      recipientId: senior.$id,
      type: 'ATTENDANCE_ABSENT',
      title: `Attendance absences for ${lead.name}'s team`,
      body: [
        `Attendance for ${dateKey} after the 10 AM Eastern cutoff.`,
        leadAbsent ? `Team Lead absent: ${lead.name}.` : '',
        absentAgents.length ? `Agents absent: ${absentAgents.map(agent => agent.name).join(', ')}.` : '',
      ].filter(Boolean).join(' '),
      targetType: 'attendance',
    }, senior, 'abs_' + key).catch(error => {
      if (isDuplicateDocument(error)) return null;
      throw error;
    }) : null;

    const absentMembers = leadAbsent ? [lead, ...absentAgents] : absentAgents;
    for (const member of absentMembers) {
      if (!notice && attendance.has(member.$id)) continue;
      const existing = await getAttendanceDoc(databases, { dateKey, userId: member.$id });
      if (existing?.present || (!notice && existing)) continue;
      const createId = 'rabs_' + createHash('sha256').update(JSON.stringify([dateKey, member.$id])).digest('hex').slice(0, 30);
      const input = {
        dateKey, userId: member.$id, teamLeadId: lead.$id,
        patch: notice ? { absentNotifiedAt: now.toISOString() } : {},
        existing, createId,
      };
      await upsertAttendanceDoc(databases, input).catch(async error => {
        if (!isDuplicateDocument(error)) throw error;
        if (!notice) return;
        const concurrentRecord = await getAttendanceDoc(databases, { dateKey, userId: member.$id });
        if (!concurrentRecord) throw error;
        if (!concurrentRecord.present) await upsertAttendanceDoc(databases, { ...input, existing: concurrentRecord });
      });
    }
    if (!notice) continue;
    result.teamLeadAbsentNotified += Number(leadAbsent);
    result.agentAbsentNotified += absentAgents.length;
  }
  return result;
}
