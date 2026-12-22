import { checkAndNotifyAdminAttendanceEscalationsAction, checkAndNotifyMyTeamAbsencesAction } from '@/app/actions/attendance/notifications';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { createNotificationRecord, createNotificationsForRecipients } from '@/lib/server/notifications';

jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/current-user', () => ({
  assertAuthenticatedUserId: jest.fn(),
  getAuthenticatedUserDoc: jest.fn(),
}));
jest.mock('@/lib/server/notifications', () => ({
  createNotificationRecord: jest.fn(),
  createNotificationsForRecipients: jest.fn(),
}));

const user = ($id: string, role: string, teamLeadId?: string) => ({
  $id, name: $id, role, department: 'resume', isActive: true, teamLeadId,
});
const senior = user('senior', 'senior_tl');
const otherSenior = user('other-senior', 'senior_tl');
const lead = user('lead', 'team_lead', senior.$id);
const otherLead = user('other-lead', 'team_lead', otherSenior.$id);
const unlinked = user('unlinked-lead', 'team_lead');
const agent = user('agent', 'agent', lead.$id);
const presentAgent = user('present-agent', 'agent', lead.$id);
const db = {
  uncachedReads: { listDocuments: jest.fn() },
  listDocuments: jest.fn(),
  createDocument: jest.fn(),
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(new Date('2026-12-22T15:15:00Z'));
  (createAdminClient as jest.Mock).mockResolvedValue({ databases: db });
  const attendance = [{ $id: 'present-record', userId: presentAgent.$id, present: true }];
  db.uncachedReads.listDocuments.mockImplementation(async (_, collection, queries: string[]) => {
    if (collection === COLLECTIONS.ATTENDANCE) return { documents: [...attendance] };
    if (queries.some(query => query.includes('senior_tl'))) {
      return { documents: [senior, otherSenior, lead, otherLead, unlinked] };
    }
    return { documents: [agent, presentAgent] };
  });
  db.listDocuments.mockImplementation(async (_, __, queries: string[]) => ({
    documents: attendance.filter(row => queries.some(query => query.includes(JSON.stringify(row.userId)))),
  }));
  db.createDocument.mockImplementation(async (_, __, id, row) => {
    const record = { $id: id, ...row };
    attendance.push(record);
    return record;
  });
  const sent = new Set();
  (createNotificationRecord as jest.Mock).mockImplementation(async (_, input, _recipient, id) => {
    if (sent.has(id)) throw { type: 'document_already_exists' };
    sent.add(id);
    return input;
  });
});

afterEach(() => jest.useRealTimers());

it.each(['admin', 'operations'])('routes Resume absences to the reporting Seniors when triggered by %s', async role => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: role, role, department: 'sales' });
  const result = await checkAndNotifyAdminAttendanceEscalationsAction({ currentUserId: role, departmentScope: 'resume' });
  expect(result).toMatchObject({ teamLeadAbsentNotified: 2, agentAbsentNotified: 1 });
  expect(createNotificationsForRecipients).not.toHaveBeenCalled();
  const alerts = (createNotificationRecord as jest.Mock).mock.calls.map(([, input]) => input);
  expect(alerts.map(alert => alert.recipientId)).toEqual([senior.$id, otherSenior.$id]);
  expect(alerts[0].body).toContain('Team Lead absent: lead.');
  expect(alerts[0].body).toContain('Agents absent: agent.');
  expect(alerts[0].body).not.toContain('present-agent');
  expect(alerts[1].body).not.toContain('Agents absent');
  expect(db.createDocument.mock.calls.map(([, , , record]) => record)).toContainEqual(
    expect.objectContaining({ userId: unlinked.$id, present: false, absentNotifiedAt: null }),
  );
});

it('allows a TL or Senior to trigger the same notice without duplicate delivery', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValueOnce(lead).mockResolvedValueOnce(senior);
  await expect(checkAndNotifyMyTeamAbsencesAction({ currentUserId: lead.$id })).resolves.toMatchObject({ notified: 1 });
  await expect(checkAndNotifyAdminAttendanceEscalationsAction({ currentUserId: senior.$id, departmentScope: 'resume' }))
    .resolves.toMatchObject({ teamLeadAbsentNotified: 0, agentAbsentNotified: 0 });
  const calls = (createNotificationRecord as jest.Mock).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[0][1].recipientId).toBe(senior.$id);
  expect(calls[1][3]).toBe(calls[0][3]);
  expect(db.createDocument).toHaveBeenCalledTimes(2);
});

it('does not alert before the weekday cutoff', async () => {
  jest.setSystemTime(new Date('2026-12-22T14:59:00Z'));
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue(senior);
  await checkAndNotifyAdminAttendanceEscalationsAction({ currentUserId: senior.$id, departmentScope: 'resume' });
  expect(db.uncachedReads.listDocuments).not.toHaveBeenCalled();
  expect(createNotificationRecord).not.toHaveBeenCalled();
});
