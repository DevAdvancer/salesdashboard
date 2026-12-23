import fc from 'fast-check';
import { Query } from 'node-appwrite';
import { canCreateResumeProfile, canHandleCall } from '@/lib/utils/call-assignment';
import { canReceiveDeactivationHandoff } from '@/lib/utils/user-deactivation';
import { getResumeIntake } from '@/lib/server/resume-report-scope';
import { handoffDeactivatedUserProfiles } from '@/lib/server/user-deactivation';

jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));

it('limits agent creation to Resume and call conversion to the Resume department', () => {
  fc.assert(fc.property(fc.constantFrom('sales', 'resume'), fc.boolean(), (department, ownCall) => {
    const agent = { $id: 'agent', role: 'agent', department } as const;
    expect(canCreateResumeProfile(agent)).toBe(department === 'resume');
    expect(canHandleCall(agent, { assignedToId: ownCall ? 'agent' : 'other' })).toBe(department === 'resume');
  }));
});

it('keeps handoff recipients active, in the same department and within the team lead’s scope', () => {
  fc.assert(fc.property(fc.constantFrom('sales', 'resume'), fc.boolean(), fc.boolean(),
    (department, active, sameTeam) => {
      const lead = { $id: 'lead', role: 'team_lead', name: 'Lead', department: 'resume' };
      const source = { $id: 'source', role: 'agent', name: 'Source', department: 'resume', teamLeadId: 'lead' };
      const recipient = { ...source, $id: 'recipient', department, isActive: active, teamLeadId: sameTeam ? 'lead' : 'other' };
      expect(canReceiveDeactivationHandoff(lead, source, recipient)).toBe(department === 'resume' && active && sameTeam);
    }));
});

it('reports each profile once and keeps creator credit when an assignee changes', async () => {
  const listDocuments = jest.fn().mockResolvedValueOnce({ documents: [
    { $id: 'manual', createdBy: 'original', createdByName: 'Alex', assignedToId: 'recipient' },
    { $id: 'sales', createdBy: 'other', createdByName: 'Alex', callRequestId: 'call' },
    { $id: 'admin', createdBy: 'other', createdByName: 'Alex', callRequestId: 'internal-call' },
  ] }).mockResolvedValueOnce({ documents: [
    { $id: 'call', leadId: 'sales-lead' },
    { $id: 'internal-call', leadId: 'resume-admin:internal-call' },
  ] });
  const intake = await getResumeIntake({ listDocuments } as never, null, '2026-12-01', '2026-12-31');
  expect(intake).toEqual({ created: 1, fromCalls: 1, fromResumeAdmin: 1, people: [
    { personId: 'original', name: 'Alex', created: 1, fromCalls: 0, fromResumeAdmin: 0 },
    { personId: 'other', name: 'Alex', created: 0, fromCalls: 1, fromResumeAdmin: 1 },
  ] });
});

it('changes only the assignee and update timestamp, and detects a stale Resume handoff', async () => {
  const version = '2026-12-01T10:00:00.000Z';
  const updateDocuments = jest.fn().mockResolvedValueOnce({ documents: [{ $id: 'profile' }] })
    .mockResolvedValueOnce({ documents: [] });
  const plan = {
    profiles: [{ $id: 'profile', $updatedAt: version }],
    source: { $id: 'source' }, recipient: { $id: 'recipient', name: 'Recipient' },
  } as never;
  const db = { updateDocuments } as never;
  await expect(handoffDeactivatedUserProfiles(db, plan, 10)).resolves.toBe(1);
  expect(updateDocuments.mock.calls[0][2]).toEqual({
    assignedToId: 'recipient', assignedToName: 'Recipient', updatedAt: expect.any(String),
  });
  expect(updateDocuments.mock.calls[0][3]).toEqual([
    Query.equal('$id', 'profile'), Query.equal('assignedToId', 'source'), Query.equal('$updatedAt', version),
  ]);
  await expect(handoffDeactivatedUserProfiles(db, plan, 10)).rejects.toThrow('A Resume profile changed');
});
