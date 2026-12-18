import { after } from 'next/server';
import { createNotificationRecord } from '@/lib/server/notifications';
import { sendNotificationEmail } from '@/lib/server/email-service';

jest.mock('next/server', () => ({ after: jest.fn() }));
jest.mock('@/lib/server/web-push', () => ({ queuePushToUser: jest.fn() }));
jest.mock('@/lib/server/email-service', () => ({ sendNotificationEmail: jest.fn(async () => ({})) }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: async () => ({
  users: { get: async () => ({ email: 'primary@example.test' }) },
}) }));
const db = { createDocument: jest.fn(async () => ({ $id: 'alert' })) } as any;
const input = { recipientId: 'recipient', type: 'status', title: 'Documents pending', body: 'Please check', targetId: 'call', targetType: 'call_request' };
beforeEach(() => jest.clearAllMocks());

it.each([['sales', '/my-call-requests'], ['resume', '/call-requests']])('routes %s call notifications after saving the bell alert', async (department, path) => {
  await createNotificationRecord(db, input, { department, notificationEmails: 'alt@example.test; ALT@example.test' });
  expect(db.createDocument).toHaveBeenCalledTimes(1);
  expect(sendNotificationEmail).not.toHaveBeenCalled();
  await (after as jest.Mock).mock.calls[0][0]();
  expect(sendNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({
    to: 'alt@example.test', resumeAlert: true, text: expect.stringContaining(path),
  }));
});

it('respects opt-out and uses the primary address when there is no override', async () => {
  const profile = { ...input, targetType: 'resume_profile' };
  await createNotificationRecord(db, profile, { notificationsEnabled: false });
  expect(sendNotificationEmail).not.toHaveBeenCalled();
  await createNotificationRecord(db, profile, {});
  expect(sendNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'primary@example.test' }));
});
