'use server';

import { createAdminClient } from "@/lib/server/appwrite";
import { getAuthenticatedUserDoc } from "@/lib/server/current-user";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { Query, type Models } from "node-appwrite";
import { getResumeIntake, resumeReportUserIds, type ResumeIntakeRow } from '@/lib/server/resume-report-scope';
import type { CallRequest, ResumeProfile } from '@/lib/types';
import { differenceInMinutes } from "date-fns";

export async function getResumeReportsAction(startDateIso: string, endDateIso: string) {
  const actor = await getAuthenticatedUserDoc();
  if (!actor || actor.department !== 'resume') {
    if (actor?.role !== 'admin' && actor?.role !== 'developer' && actor?.role !== 'operations' && actor?.role !== 'monitor') {
      throw new Error("Access denied");
    }
  }

  const { databases } = await createAdminClient();

  const assignedToIds = await resumeReportUserIds(databases, actor);

  const callsQueries: string[] = [
    Query.equal('status', 'call_done'),
    Query.select(['$id', 'assignedToId', 'assignedToName']),
    Query.greaterThanEqual('updatedAt', startDateIso),
    Query.lessThanEqual('updatedAt', endDateIso),
    Query.limit(1000)
  ];
  if (assignedToIds) {
    // If the list is large, we might need multiple queries, but typically teams are small.
    // However, Appwrite Query.equal takes an array of values!
    callsQueries.push(Query.equal('assignedToId', assignedToIds));
  }

  const profilesQueries: string[] = [
    Query.equal('movedToMarketing', true),
    Query.select(['$id', 'assignedToId', 'assignedToName', 'complianceApprovedAt', 'marketingMovedAt']),
    Query.greaterThanEqual('marketingMovedAt', startDateIso),
    Query.lessThanEqual('marketingMovedAt', endDateIso),
    Query.limit(1000)
  ];
  if (assignedToIds) {
    profilesQueries.push(Query.equal('assignedToId', assignedToIds));
  }

  // Completed Profiles (movedToMarketing === true AND marketingMovedAt in range)
  const [completedCallsRes, completedProfilesRes, intake] = await Promise.all([
    databases.listDocuments<Models.Document & Pick<CallRequest, 'assignedToId' | 'assignedToName'>>(
      DATABASE_ID, COLLECTIONS.CALL_REQUESTS, callsQueries,
    ),
    databases.listDocuments<Models.Document & Pick<ResumeProfile, 'assignedToId' | 'assignedToName' | 'complianceApprovedAt' | 'marketingMovedAt'>>(
      DATABASE_ID, COLLECTIONS.RESUME_PROFILES, profilesQueries,
    ),
    getResumeIntake(databases, assignedToIds, startDateIso, endDateIso),
  ]);

  let totalMinutes = 0;
  let countWithTiming = 0;

  type AgentStats = ResumeIntakeRow & {
    completedCallsCount: number;
    completedProfilesCount: number;
    totalMinutes: number;
    countWithTiming: number;
  };
  const emptyMetrics = { completedCallsCount: 0, completedProfilesCount: 0, totalMinutes: 0, countWithTiming: 0 };
  const agentStats = new Map(intake.people.map(person => [person.personId, { ...person, ...emptyMetrics }]));

  function statsForAssignee(doc: Pick<ResumeProfile, 'assignedToId' | 'assignedToName'>): AgentStats {
    const personId = doc.assignedToId || (doc.assignedToName ? `legacy-name:${doc.assignedToName}` : 'unassigned');
    const existing = agentStats.get(personId);
    if (existing) {
      if (existing.name === 'Name unavailable' && doc.assignedToName) existing.name = doc.assignedToName;
      return existing;
    }
    const name = doc.assignedToName || (doc.assignedToId ? 'Name unavailable' : 'Unassigned');
    const stats = { personId, name, fromCalls: 0, fromResumeAdmin: 0, created: 0, ...emptyMetrics };
    agentStats.set(personId, stats);
    return stats;
  }

  completedCallsRes.documents.forEach(doc => {
    statsForAssignee(doc).completedCallsCount++;
  });

  completedProfilesRes.documents.forEach(doc => {
    const stats = statsForAssignee(doc);
    stats.completedProfilesCount++;

    if (doc.complianceApprovedAt && doc.marketingMovedAt) {
      const timingMinutes = differenceInMinutes(new Date(doc.marketingMovedAt), new Date(doc.complianceApprovedAt));
      if (timingMinutes >= 0) {
        stats.totalMinutes += timingMinutes;
        stats.countWithTiming++;
        totalMinutes += timingMinutes;
        countWithTiming++;
      }
    }
  });

  const agentReports = Array.from(agentStats.values()).map(stats => {
    const avgMinutes = stats.countWithTiming > 0 ? Math.floor(stats.totalMinutes / stats.countWithTiming) : 0;
    const avgHours = Math.floor(avgMinutes / 60);
    const avgMins = avgMinutes % 60;
    const avgTimingStr = stats.countWithTiming > 0 ? `${avgHours}h ${avgMins}m` : "N/A";

    return {
      personId: stats.personId,
      assignedToName: stats.name,
      fromCalls: stats.fromCalls,
      fromResumeAdmin: stats.fromResumeAdmin,
      created: stats.created,
      completedCallsCount: stats.completedCallsCount,
      completedProfilesCount: stats.completedProfilesCount,
      avgTimingStr
    };
  });

  // Sort by completed profiles desc, then calls desc
  agentReports.sort((a, b) => {
    if (b.completedProfilesCount !== a.completedProfilesCount) return b.completedProfilesCount - a.completedProfilesCount;
    return b.completedCallsCount - a.completedCallsCount || a.assignedToName.localeCompare(b.assignedToName);
  });

  const avgMinutes = countWithTiming > 0 ? Math.floor(totalMinutes / countWithTiming) : 0;
  const avgHours = Math.floor(avgMinutes / 60);
  const avgMins = avgMinutes % 60;
  const avgTimingStr = countWithTiming > 0 ? `${avgHours}h ${avgMins}m` : "N/A";

  return {
    completedCallsCount: completedCallsRes.total,
    completedProfilesCount: completedProfilesRes.total,
    avgTimingStr,
    agentReports,
  };
}
