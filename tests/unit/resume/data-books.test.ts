import { Query } from 'node-appwrite';
import { getResumeDataBooksAction } from '@/app/actions/resume-data-books';
import { createAdminClient } from '@/lib/server/appwrite';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { serializeExperience, emptyEmployerEntry } from '@/lib/utils/resume-experience';

jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/current-user', () => ({ getAuthenticatedUserDoc: jest.fn() }));

it('scopes agent rows and distinguishes the caller, writer, and multiple employers', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'writer', role: 'agent', department: 'resume' });
  const listDocuments = jest.fn().mockResolvedValueOnce({ documents: [{
    $id: 'profile', candidateName: 'Jordan Vale', stage: 'Sent', assignedToName: 'Writer',
    stageUpdatedAt: '2026-12-22T12:00:00Z', callRequestId: 'call',
    data: JSON.stringify({ visaStatus: 'F1', technology: 'Python', experience: serializeExperience([
      { ...emptyEmployerEntry(), employer: 'Northwind' }, { ...emptyEmployerEntry(), employer: 'Contoso' },
    ]) }),
  }] }).mockResolvedValueOnce({ documents: [{
    $id: 'call', status: 'call_done', chat: JSON.stringify([
      { team: 'system', body: 'Status changed to "Call done".', senderName: 'Caller' },
    ]),
  }] });
  (createAdminClient as jest.Mock).mockResolvedValue({ databases: { listDocuments } });
  await expect(getResumeDataBooksAction()).resolves.toEqual([expect.objectContaining({
    candidate: 'Jordan Vale', resumeCall: 'Caller', writer: 'Writer', visa: 'F1',
    clients: ['Northwind', 'Contoso'], deliveredAt: '2026-12-22T12:00:00Z', assignedAt: '',
  })]);
  expect(listDocuments.mock.calls[0][2]).toContain(Query.equal('assignedToId', ['writer']));
});

it('denies Sales agents access to Data Books', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'sales', role: 'agent', department: 'sales' });
  await expect(getResumeDataBooksAction()).rejects.toThrow('Access denied');
});
