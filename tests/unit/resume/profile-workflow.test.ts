import fc from 'fast-check';
import { RESUME_PROFILE_STAGES } from '@/lib/types';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { createAdminClient } from '@/lib/server/appwrite';
import { createResumeProfileAction, reviewResumeStallAction, submitResumeForApprovalAction, updateComplianceNotesAction, updateResumeProfileAction, moveResumeProfileToMarketingAction, updateComplianceStatusAction } from '@/app/actions/resume-profiles';
import { pendingStallRequest, resumeStageHistory } from '@/lib/utils/resume-stage-history';
import { getResumeDashboardDataAction } from '@/app/actions/resume-dashboard';
import { createNotificationsForRecipients } from '@/lib/server/notifications';
import { scheduleResumeDeadline } from '@/lib/server/resume-deadline';
import { after } from 'next/server';

jest.mock('@/lib/services/audit-service', () => ({ logAction: jest.fn() }));
jest.mock('@/lib/server/resume-deadline', () => ({ scheduleResumeDeadline: jest.fn() }));
jest.mock('next/server', () => ({ after: jest.fn() }));
jest.mock('@/lib/server/current-user', () => ({ getAuthenticatedUserDoc: jest.fn() }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/notifications', () => ({ createNotificationsForRecipients: jest.fn() }));
jest.mock('@/lib/services/user-service', () => ({ getAgentsByTeamLead: jest.fn() }));
jest.mock('node-appwrite', () => ({
  ID: { unique: () => 'id' }, Query: {
    select: JSON.stringify, limit: String, equal: (key: string, value: unknown) => [key, value],
    greaterThanEqual: jest.fn(), lessThanEqual: jest.fn(), isNull: jest.fn(), and: jest.fn(), or: jest.fn(),
  }
}));

const profile = { $id: 'p', stage: 'Sent', complianceStatus: 'approved',
  complianceApprovedById: 'reviewer', complianceApprovedAt: '2026-12-15T15:00:00Z', assignedToId: 'agent' };
const getDocument = jest.fn();
const db = { uncachedReads: { getDocument }, updateDocument: jest.fn(), updateDocuments: jest.fn(),
  clearReadCacheForCollection: jest.fn(), createDocument: jest.fn(), listDocuments: jest.fn() };
beforeEach(() => {
  jest.clearAllMocks();
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'agent', role: 'agent', department: 'resume' });
  (createAdminClient as jest.Mock).mockResolvedValue({ databases: db });
  getDocument.mockResolvedValue(profile);
  db.updateDocument.mockImplementation(async (_db, _collection, _id, patch) => ({ ...profile, ...patch }));
});

it('assigns a manually created Resume profile to its agent creator', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'agent', name: 'Agent', role: 'agent', department: 'resume' });
  db.createDocument.mockImplementationOnce(async (_db, _collection, id, data) => ({ $id: id, ...data }));
  await expect(createResumeProfileAction({ candidateName: 'Candidate', assignedToId: 'other', assignedToName: 'Other' }))
    .resolves.toMatchObject({ createdBy: 'agent', assignedToId: 'agent', assignedToName: 'Agent', callRequestId: null });
});

it('keeps compliance metadata out of ordinary writes and every stage transition', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom(...RESUME_PROFILE_STAGES), fc.constantFrom(...RESUME_PROFILE_STAGES.filter(stage => stage !== 'Stalled'), undefined), async (from, stage) => {
    getDocument.mockResolvedValue({ ...profile, stage: from });
    (scheduleResumeDeadline as jest.Mock).mockClear();
    const result = await updateResumeProfileAction({ $id: 'p', stage, candidateName: 'Person', stageReason: 'Work finished' });
    expect(result.complianceApprovedById).toBeNull();
    const patch = db.updateDocument.mock.calls.at(-1)[3];
    expect(Object.keys(patch).filter(key => key.startsWith('compliance'))).toEqual([]);
    if (stage !== undefined && stage !== from) {
      expect(scheduleResumeDeadline).toHaveBeenCalledWith('p', stage, patch.stageUpdatedAt);
      expect(scheduleResumeDeadline).toHaveBeenCalledTimes(1);
      expect(resumeStageHistory(result.data).at(-1)).toMatchObject({ from, to: stage, reason: 'Work finished', actorId: 'agent' });
    } else expect(scheduleResumeDeadline).not.toHaveBeenCalled();
    expect(Boolean(patch.stageUpdatedAt)).toBe(stage !== undefined && stage !== from);
  }));
});

it.each(['pending', 'rejected'])('blocks stage changes when compliance is %s', async status => {
  getDocument.mockResolvedValue({ ...profile, complianceStatus: status });
  await expect(updateResumeProfileAction({ $id: 'p', stage: 'Modification/Approval' })).rejects.toThrow(/Compliance|awaiting approval/);
  expect(db.updateDocument).not.toHaveBeenCalled();
});

it('requires both the saved Modification/Approval stage and compliance approval for Marketing', async () => {
  for (const stage of RESUME_PROFILE_STAGES) {
    for (const complianceStatus of ['pending', 'approved', 'rejected']) {
      getDocument.mockResolvedValue({ ...profile, stage, complianceStatus });
      const action = moveResumeProfileToMarketingAction('p', 'Ready for marketing');
      if (stage === 'Modification/Approval' && complianceStatus === 'approved') {
        await expect(action).resolves.toMatchObject({ movedToMarketing: true });
      } else await expect(action).rejects.toThrow('Marketing requires');
    }
  }
  expect(db.updateDocument).toHaveBeenCalledTimes(1);
});

it('only permits authorized decisions, returns the saved status and defers delivery', async () => {
  getDocument.mockResolvedValue({ ...profile, createdBy: 'creator', complianceStatus: 'pending' });
  await expect(updateComplianceStatusAction('p', 'approved')).rejects.toThrow('Only compliance');
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'reviewer', role: 'compliance' });
  await expect(updateComplianceStatusAction('p', 'pending' as any)).rejects.toThrow('Invalid');
  await expect(updateComplianceStatusAction('p', 'approved')).resolves.toMatchObject({ complianceStatus: 'approved', complianceApprovedById: 'reviewer' });
  expect(after).toHaveBeenCalledTimes(1);
  await (after as jest.Mock).mock.calls[0][0]();
  expect(createNotificationsForRecipients).toHaveBeenCalledWith(db, ['agent'], expect.objectContaining({ targetType: 'resume_profile' }));
  getDocument.mockResolvedValue(profile);
  await updateComplianceStatusAction('p', 'approved');
  expect(db.updateDocument).toHaveBeenCalledTimes(1);
});

it('shows the stage and review totals using scoped, projected lists', async () => {
  db.listDocuments.mockResolvedValue({ documents: [profile, { ...profile, $id: 'b', movedToMarketing: true, complianceStatus: 'pending' }] });
  const result = await getResumeDashboardDataAction({ from: '2026-12-15', to: '2026-12-15' });
  expect(result.stageDistribution.map(row => row.value)).toEqual([0, 0, 0, 1, 0, 0, 1]);
  expect(result.complianceOverview).toMatchObject({ approved: 1, pending: 1 });
  expect(result.topMetrics.inMarketing).toBe(1);
  expect(db.listDocuments).toHaveBeenCalledTimes(2);
  expect(db.listDocuments.mock.calls[0][2]).toContainEqual(['assignedToId', ['agent']]);
  expect(db.listDocuments.mock.calls[0][2][0]).not.toContain('"data"');
});

it('keeps only the latest five activities, including unassigned activity outside the KPI table', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'admin', role: 'admin' });
  db.listDocuments.mockResolvedValue({ documents: Array.from({ length: 7 }, (_, i) => ({
    $id: String(i), assignedToId: i === 6 ? null : 'agent', assignedToName: i === 6 ? null : 'Agent',
    stage: RESUME_PROFILE_STAGES[0], createdAt: new Date(2026, 0, i + 1).toISOString(),
  })) });
  const result = await getResumeDashboardDataAction({ from: '2026-02-01', to: '2026-02-01' });
  expect(result.recentActivities.map(row => row.profileId)).toEqual(['6', '5', '4', '3', '2']);
  expect(result.kpiRows.map(row => row.agentId)).toEqual(['agent']);
  expect(result.topMetrics.totalActive).toBe(7);
});

it('will not commit a stage if its deadline could not be published', async () => {
  (scheduleResumeDeadline as jest.Mock).mockRejectedValueOnce(new Error('queue unavailable'));
  await expect(updateResumeProfileAction({ $id: 'p', stage: 'Formatting', stageReason: 'Ready to format' })).rejects.toThrow('queue unavailable');
  expect(db.updateDocument).not.toHaveBeenCalled();
});

it('requires explicit submission before compliance can approve', async () => {
  getDocument.mockResolvedValue({ ...profile, stage: 'Tenure making', complianceStatus: null });
  const submitted = await submitResumeForApprovalAction('p', 'Ready for compliance');
  expect(submitted).toMatchObject({ stage: 'Approval', complianceStatus: 'pending' });
  expect(scheduleResumeDeadline).toHaveBeenCalledWith('p', 'Approval', expect.any(String));
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'reviewer', role: 'compliance' });
  await expect(updateComplianceStatusAction('p', 'approved')).rejects.toThrow('Send this profile');
  getDocument.mockResolvedValue(submitted);
  await expect(updateComplianceStatusAction('p', 'approved')).resolves.toMatchObject({ complianceStatus: 'approved' });
});

it('requires a reason and ignores client-supplied history', async () => {
  await expect(updateResumeProfileAction({ $id: 'p', stage: 'Formatting', stageReason: '  ' })).rejects.toThrow('Enter a reason');
  expect(db.updateDocument).not.toHaveBeenCalled();
  const updated = await updateResumeProfileAction({ $id: 'p', data: { stageHistory: [{ reason: 'forged' }] } });
  expect(resumeStageHistory(updated.data)).toEqual([]);
});

it('rejects a stale stage write without replacing the newer history', async () => {
  const version = '2026-12-15T15:00:00Z';
  getDocument.mockResolvedValue({ ...profile, $updatedAt: version });
  db.updateDocuments.mockResolvedValueOnce({ documents: [] });
  await expect(updateResumeProfileAction({ $id: 'p', stage: 'Formatting', stageReason: 'Ready to format' }))
    .rejects.toThrow('This profile changed');
  expect(db.updateDocuments.mock.calls[0][3]).toEqual([['$id', 'p'], ['$updatedAt', version]]);
  expect(db.updateDocument).not.toHaveBeenCalled();
  expect(after).not.toHaveBeenCalled();
});

it.each(['approved', 'rejected'] as const)('keeps the active stage until Stalled is %s by a reporting lead', async decision => {
  const agent = { $id: 'agent', name: 'Agent', department: 'resume', role: 'agent', teamLeadId: 'lead' };
  const lead = { $id: 'lead', name: 'Lead', department: 'resume', role: 'team_lead', teamLeadId: 'senior' };
  const senior = { $id: 'senior', name: 'Senior', department: 'resume', role: 'senior_tl' };
  let stored = { ...profile };
  getDocument.mockImplementation(async (_, __, id) => ({ agent, lead, senior })[id] ?? stored);
  db.updateDocument.mockImplementation(async (_, __, ___, patch) => (stored = { ...stored, ...patch }));
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue(agent);
  const queued = await updateResumeProfileAction({ $id: 'p', stage: 'Stalled', stageReason: 'Candidate unavailable' });
  expect(queued.stage).toBe('Sent');
  const request = pendingStallRequest(resumeStageHistory(queued.data));
  expect(request).toMatchObject({ reason: 'Candidate unavailable', actorId: 'agent' });
  await (after as jest.Mock).mock.calls[0][0]();
  expect(createNotificationsForRecipients).toHaveBeenCalledWith(db, ['lead', 'senior'],
    expect.objectContaining({ type: 'resume_stall_review' }), expect.any(Map));
  await expect(reviewResumeStallAction('p', request!.id, decision, 'Validated')).rejects.toThrow('Only the reporting');
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ ...lead, $id: 'outsider' });
  await expect(reviewResumeStallAction('p', request!.id, decision, 'Validated')).rejects.toThrow('not eligible');
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue(senior);
  const decided = await reviewResumeStallAction('p', request!.id, decision, 'Validated with the team');
  expect(decided.stage).toBe(decision === 'approved' ? 'Stalled' : 'Sent');
  expect(pendingStallRequest(resumeStageHistory(decided.data))).toBeNull();
  expect(resumeStageHistory(decided.data).at(-1)).toMatchObject({ type: `stall_${decision}`, reason: 'Validated with the team' });
  expect(scheduleResumeDeadline).not.toHaveBeenCalled();
  await expect(reviewResumeStallAction('p', request!.id, decision, 'Already reviewed')).rejects.toThrow('no longer pending');
});

it('locks regular edits and compliance writes once sent to Marketing', async () => {
  getDocument.mockResolvedValue({ ...profile, movedToMarketing: true, complianceStatus: 'pending' });
  await expect(updateResumeProfileAction({ $id: 'p', candidateName: 'Changed' })).rejects.toThrow('read-only');
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'reviewer', role: 'compliance' });
  await expect(updateComplianceNotesAction('p', 'Changed')).rejects.toThrow('read-only');
  await expect(updateComplianceStatusAction('p', 'approved')).rejects.toThrow('read-only');
  expect(db.updateDocument).not.toHaveBeenCalled();
});
