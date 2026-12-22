/** @jest-environment node */
import { Query } from 'node-appwrite';
import { send } from '@vercel/queue';
import { createAdminClient } from '@/lib/server/appwrite';
import { sendNotificationEmail } from '@/lib/server/email-service';
import { scheduleResumeDeadline, validDeadline, SLA_TOPIC } from '@/lib/server/resume-deadline';
import { deliverResumeDeadline, slaRecipients } from '@/lib/services/resume-sla-service';
import { resumeStageName, stageSlaLabel } from '@/lib/constants/resume-sla';

jest.mock('@vercel/queue', () => ({ send: jest.fn() }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/email-service', () => ({ sendNotificationEmail: jest.fn(async () => ({ accepted: ['ok'] })) }));
jest.mock('@/lib/server/web-push', () => ({ queuePushToUser: jest.fn() }));

const startedAt = '2026-12-01T10:00:00.000Z';
const job = { profileId: 'p', stage: 'Sent' as const, startedAt, due: Date.parse(startedAt) + 3600000 };
const profile = { $id: 'p', assignedToId: 'agent', candidateName: 'Example', stage: 'Sent', stageUpdatedAt: startedAt };
const user = ($id: string, role: string, teamLeadId?: string) => ({ $id, role, teamLeadId, isActive: true, department: 'resume' });
const users = [user('agent', 'agent', 'lead'), user('lead', 'team_lead', 'senior'), user('senior', 'senior_tl'),
  user('unrelated', 'team_lead'), user('otherSenior', 'senior_tl')];
const reads = { getDocument: jest.fn(), listDocuments: jest.fn() };
const db = { uncachedReads: reads, createDocument: jest.fn(), updateDocuments: jest.fn(), clearReadCacheForCollection: jest.fn() };
const notifications = new Map();
const env = process.env;
beforeEach(() => {
  jest.useFakeTimers({ now: job.due });
  jest.clearAllMocks();
  process.env = { ...env, CRON_SECRET: 'test-only', VERCEL_ENV: 'production' };
  notifications.clear();
  (createAdminClient as jest.Mock).mockResolvedValue({ databases: db, users: { get: async (id: string) => ({ email: id + '@example.test' }) } });
  reads.getDocument.mockResolvedValue(profile);
  reads.listDocuments.mockResolvedValue({ documents: users });
  db.createDocument.mockImplementation(async (_, __, id, data) => {
    if (notifications.has(id)) throw { type: 'document_already_exists' };
    notifications.set(id, data);
    return { $id: id };
  });
});
afterEach(() => { process.env = env; jest.useRealTimers(); });

it.each([
  ['Tenure making', 2], ['Approval', 1], ['Formatting', 3], ['Sent', 1], ['Modification/Approval', 24],
] as const)('schedules %s without reading Appwrite and rejects an altered job', async (stage, hours) => {
  jest.setSystemTime(Date.parse(startedAt));
  await scheduleResumeDeadline('p', stage, startedAt);
  const [topic, payload, options] = (send as jest.Mock).mock.calls[0];
  expect(topic).toBe(SLA_TOPIC);
  expect(options.delaySeconds).toBe(hours * 3600);
  expect(options.retentionSeconds).toBeGreaterThan(options.delaySeconds);
  expect(validDeadline(payload)).toBe(true);
  expect(validDeadline({ ...payload, profileId: 'different' })).toBe(false);
  expect(validDeadline({ ...payload, due: 0 })).toBe(false);
  await expect(deliverResumeDeadline(payload)).rejects.toThrow('not reached');
  expect(createAdminClient).not.toHaveBeenCalled();
});

it('shows Stalled without scheduling a deadline in production', async () => {
  expect(stageSlaLabel('Stalled')).toBe('No SLA');
  await scheduleResumeDeadline('p', 'Stalled', startedAt);
  expect(send).not.toHaveBeenCalled();
  expect(validDeadline({ ...job, stage: 'Stalled', signature: 'unused' })).toBe(false);
});

it('creates one bell and sends one email per current team member across concurrent deliveries', async () => {
  await Promise.all([deliverResumeDeadline(job), deliverResumeDeadline(job)]);
  expect([...notifications.values()].map(row => row.recipientId).sort()).toEqual(['agent', 'lead', 'senior']);
  expect((sendNotificationEmail as jest.Mock).mock.calls.map(([m]) => m.to).sort()).toEqual(['agent@example.test', 'lead@example.test', 'senior@example.test']);
  expect(db.updateDocuments.mock.calls[0][3]).toContain(Query.equal('stageUpdatedAt', startedAt));
  expect(db.updateDocuments.mock.calls[0][3]).toContain(Query.equal('$id', 'p'));
});

it.each([{ movedToMarketing: true }, { stage: 'Formatting' }, { stageUpdatedAt: '2026-12-01T10:01:00Z' }, { lastAlertStage: 'Sent' }])(
  'does not query users or send for a superseded or delivered deadline %j', async change => {
    reads.getDocument.mockResolvedValue({ ...profile, ...change });
    await deliverResumeDeadline(job);
    expect(reads.getDocument).toHaveBeenCalledTimes(1);
    expect(reads.listDocuments).not.toHaveBeenCalled();
    expect(db.createDocument).not.toHaveBeenCalled();
  });

it('ignores a deleted profile and retries transient lookup failures', async () => {
  reads.getDocument.mockRejectedValueOnce({ type: 'document_not_found' }).mockRejectedValueOnce(new Error('offline'));
  await deliverResumeDeadline(job);
  await expect(deliverResumeDeadline(job)).rejects.toThrow('offline');
  expect(reads.listDocuments).not.toHaveBeenCalled();
});

it('uses the latest assignment, skips inactive people, and starts a new alert when the same stage is reentered', async () => {
  const next = new Date(Date.parse(startedAt) + 1000).toISOString();
  await deliverResumeDeadline(job);
  reads.getDocument.mockResolvedValue({ ...profile, assignedToId: 'new', stageUpdatedAt: next });
  reads.listDocuments.mockResolvedValue({ documents: [...users, user('new', 'agent', 'lead')] });
  jest.setSystemTime(job.due + 1000);
  await deliverResumeDeadline({ ...job, startedAt: next, due: job.due + 1000 });
  expect([...notifications.values()].map(row => row.recipientId)).toEqual(['agent', 'lead', 'senior', 'new', 'lead', 'senior']);
  expect(slaRecipients('agent', [{ ...users[0], isActive: false }, ...users.slice(1)] as any)).toEqual([]);
  expect(slaRecipients('lead', users as any).map(u => u.$id)).toEqual(['lead', 'senior']);
});

it('keeps legacy missing documents paused and strips old numbering', () => {
  expect(stageSlaLabel('5. Doc Missing (Not calculated in the timeline)')).toBe('Paused');
  expect(resumeStageName('2. Sent')).toBe('Sent');
  expect(resumeStageName('Draft & Approval')).toBe('Tenure making');
  expect(resumeStageName('Modification /Approval (candidate/client)')).toBe('Modification/Approval');
});

it('retries only missing records when a recipient write fails partway through the job', async () => {
  db.createDocument.mockRejectedValueOnce(new Error('unavailable'));
  await expect(deliverResumeDeadline(job)).rejects.toThrow('unavailable');
  expect(db.updateDocuments).not.toHaveBeenCalled();
  await deliverResumeDeadline(job);
  expect(notifications.size).toBe(3);
  expect(sendNotificationEmail).toHaveBeenCalledTimes(3);
});

it('respects opt-outs, overrides and a unique branch Senior TL when the TL has no parent', async () => {
  reads.listDocuments.mockResolvedValue({ documents: [
    { ...users[0], notificationEmails: 'alias@example.test' },
    { ...users[1], teamLeadId: null, branchIds: ['north'], notificationsEnabled: false },
    { ...users[2], branchIds: ['north'] }, { ...users[4], branchIds: ['south'] },
  ] });
  await deliverResumeDeadline(job);
  expect(notifications.size).toBe(3);
  expect((sendNotificationEmail as jest.Mock).mock.calls.map(([m]) => m.to).sort()).toEqual(['alias@example.test', 'senior@example.test']);
});

it('does not publish production deadlines from local or preview saves', async () => {
  process.env.VERCEL_ENV = 'preview';
  await scheduleResumeDeadline('p', 'Approval', startedAt);
  expect(send).not.toHaveBeenCalled();
  expect(createAdminClient).not.toHaveBeenCalled();
});
