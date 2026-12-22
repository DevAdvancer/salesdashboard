import { Query, type Databases } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import type { ResumeProfile, User } from '@/lib/types';

export async function resumeReportUserIds(databases: Databases, actor: User) {
  if (['admin', 'developer', 'monitor', 'operations', 'compliance'].includes(actor.role)) return null;
  const ids = [actor.$id];
  if (actor.role !== 'senior_tl' && actor.role !== 'team_lead') return ids;

  const listReports = (leaders: string[], roles: string[]) => listAllDocuments<Pick<User, '$id'>>({
    databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS,
    queries: [
      Query.equal('department', 'resume'), Query.equal('teamLeadId', leaders),
      Query.equal('role', roles), Query.select(['$id']),
    ],
    requireComplete: true,
  });
  if (actor.role === 'senior_tl') {
    const leads = await listReports(ids, ['team_lead']);
    ids.push(...leads.map(lead => lead.$id));
  }
  const agents = await listReports(ids, ['agent', 'lead_generation']);
  return [...new Set([...ids, ...agents.map(agent => agent.$id)])];
}

export interface ResumeIntakeRow {
  personId: string;
  name: string;
  fromCalls: number;
  created: number;
}

export async function getResumeIntake(
  databases: Databases, userIds: string[] | null, from: string, to: string,
) {
  // Use the immutable creator for credit. Legacy records without a creator
  // can only be attributed to their recorded assignee.
  const profiles = await listAllDocuments<ResumeProfile>({
    databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.RESUME_PROFILES,
    requireComplete: true,
    queries: [
      Query.greaterThanEqual('createdAt', from), Query.lessThanEqual('createdAt', to),
      Query.select(['$id', 'callRequestId', 'createdBy', 'createdByName', 'assignedToId', 'assignedToName']),
      ...(userIds ? [Query.or([
        Query.equal('createdBy', userIds),
        Query.and([Query.isNull('createdBy'), Query.equal('assignedToId', userIds)]),
      ])] : []),
    ],
  });
  const rows = new Map<string, ResumeIntakeRow>();
  const totals = { fromCalls: 0, created: 0 };
  for (const profile of profiles) {
    const personId = profile.createdBy || profile.assignedToId || 'unassigned';
    const name = (profile.createdBy ? profile.createdByName : profile.assignedToName)
      || (personId === 'unassigned' ? 'Unassigned' : 'Name unavailable');
    const row = rows.get(personId) ?? { personId, name, fromCalls: 0, created: 0 };
    const source = profile.callRequestId ? 'fromCalls' : 'created';
    row[source]++;
    totals[source]++;
    rows.set(personId, row);
  }
  return { ...totals, people: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}
