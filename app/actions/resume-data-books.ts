'use server';

import { Query } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { resumeStageName } from '@/lib/constants/resume-sla';
import { createAdminClient } from '@/lib/server/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { loadResumeReportCalls, resumeReportUserIds } from '@/lib/server/resume-report-scope';
import type { ResumeProfile } from '@/lib/types';
import { parseResumeCallChat } from '@/lib/utils/resume-call-source';
import { parseExperience } from '@/lib/utils/resume-experience';
import { parseResumeData } from '@/lib/utils/resume-fields';

export async function getResumeDataBooksAction() {
  const actor = await getAuthenticatedUserDoc();
  if (actor.role === 'compliance' || (actor.department !== 'resume'
    && !['admin', 'developer', 'monitor', 'operations'].includes(actor.role))) throw new Error('Access denied');
  const { databases } = await createAdminClient();
  const scope = await resumeReportUserIds(databases, actor);
  const profiles = await listAllDocuments<ResumeProfile>({
    databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.RESUME_PROFILES, requireComplete: true,
    queries: [Query.select(['$id', 'candidateName', 'stage', 'stageUpdatedAt', 'assignedToName', 'assignedToId',
      'createdByName', 'callRequestId', 'data', 'movedToMarketing', 'complianceApprovedAt']),
      Query.orderAsc('$id'), ...(scope ? [Query.equal('assignedToId', scope)] : [])],
  });
  const calls = await loadResumeReportCalls(databases, profiles.map(profile => profile.callRequestId), true);
  const value = (raw: unknown) => typeof raw === 'string' ? raw.trim() : '';
  return profiles.map(profile => {
    const data = parseResumeData(profile.data);
    const stage = resumeStageName(profile.stage);
    const call = profile.callRequestId ? calls.get(profile.callRequestId) : undefined;
    const caller = [...parseResumeCallChat(call?.chat)].reverse().find(message =>
      message.team === 'system' && message.body === 'Status changed to "Call done".');
    const employerFields = [data.experience, data.cptEmployers, data.optEmployers, data.stemOptEmployers, data.h1bEmployers];
    const clients = [...new Set(employerFields.flatMap(field =>
      parseExperience(value(field)).entries.map(entry => entry.employer.trim()).filter(Boolean)))];
    return {
      id: profile.$id,
      candidate: profile.candidateName,
      status: profile.movedToMarketing ? 'Marketing' : stage,
      visa: value(data.visaStatus),
      resumeCall: caller?.senderName || (call?.status === 'call_done' ? 'Completed' : ''),
      writer: profile.assignedToName || profile.createdByName || '',
      assignedAt: value(data.assignedAt),
      deliveredAt: value(data.deliveredAt) || (stage === 'Sent' ? profile.stageUpdatedAt : null),
      confirmedAt: profile.complianceApprovedAt,
      technology: value(data.technology),
      clients,
    };
  }).sort((a, b) => a.candidate.localeCompare(b.candidate));
}
