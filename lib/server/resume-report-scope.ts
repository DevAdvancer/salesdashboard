import { Query, type Databases } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { resumeCallSource } from '@/lib/utils/resume-call-source';
import type { CallRequest, ResumeProfile, User } from '@/lib/types';

export async function resumeReportUserIds(databases: Databases, actor: User) {
  if (actor.department === 'resume' && actor.role === 'resume_admin') return null;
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
  fromResumeAdmin: number;
  created: number;
}

export async function loadResumeReportCalls(databases: Databases, ids: Array<string | null | undefined>, includeChat = false) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const calls = new Map<string, CallRequest>();
  for (let offset = 0; offset < unique.length; offset += 100) {
    const batch = await listAllDocuments<CallRequest>({
      databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.CALL_REQUESTS, requireComplete: true,
      queries: [Query.equal('$id', unique.slice(offset, offset + 100)),
        Query.select(includeChat ? ['$id', 'leadId', 'status', 'chat'] : ['$id', 'leadId'])],
    });
    for (const call of batch) calls.set(call.$id, call);
  }
  return calls;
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
  const calls = await loadResumeReportCalls(databases, profiles.map(profile => profile.callRequestId));
  const rows = new Map<string, ResumeIntakeRow>();
  const totals = { fromCalls: 0, fromResumeAdmin: 0, created: 0 };
  for (const profile of profiles) {
    const personId = profile.createdBy || profile.assignedToId || 'unassigned';
    const name = (profile.createdBy ? profile.createdByName : profile.assignedToName)
      || (personId === 'unassigned' ? 'Unassigned' : 'Name unavailable');
    const row = rows.get(personId) ?? { personId, name, fromCalls: 0, fromResumeAdmin: 0, created: 0 };
    const source = !profile.callRequestId ? 'created'
      : resumeCallSource(calls.get(profile.callRequestId)?.leadId) === 'resume_admin' ? 'fromResumeAdmin' : 'fromCalls';
    row[source]++;
    totals[source]++;
    rows.set(personId, row);
  }
  return { ...totals, people: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}
