/** @jest-environment node */
const mockSendDaily = jest.fn();
jest.mock('@/lib/server/target-assignment-email', () => ({ sendDailyTeamTargetEmails: (...args: unknown[]) => mockSendDaily(...args) }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: async () => ({ databases: { clearReadCacheForCollection: jest.fn() } }) }));
import { GET } from '@/app/api/cron/target-assignment-email/route';

const call = (secret = 'cron') => GET(new Request('http://localhost/api/cron/target-assignment-email', { headers: { authorization: `Bearer ${secret}` } }));
const saved = process.env.CRON_SECRET;
beforeEach(() => { jest.clearAllMocks(); process.env.CRON_SECRET = 'cron'; mockSendDaily.mockResolvedValue({ teams: 1, sent: 1, skipped: 0, failed: 0 }); });
afterEach(() => { jest.useRealTimers(); if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved; });

test('rejects calls without the cron secret', async () => {
  expect((await call('wrong')).status).toBe(401);
  expect(mockSendDaily).not.toHaveBeenCalled();
});
test.each([['2026-07-15T13:00:00Z', 'EDT'], ['2026-12-15T14:00:00Z', 'EST']])('at 9 AM Eastern (%s, %s) it emails the previous Eastern day', async (now) => {
  jest.useFakeTimers({ now: new Date(now) });
  const response = await call();
  expect(response.status).toBe(200);
  const [, window] = mockSendDaily.mock.calls[0];
  const day = now.startsWith('2026-07') ? '2026-07-14' : '2026-12-14';
  await expect(response.json()).resolves.toMatchObject({ day });
  expect(Date.parse(window.from)).toBeLessThan(Date.parse(window.to));
});
test('skips the other UTC hour without reading anything', async () => {
  jest.useFakeTimers({ now: new Date('2026-07-15T14:00:00Z') });
  await expect((await call()).json()).resolves.toMatchObject({ skipped: 'Not 9 AM Eastern' });
  expect(mockSendDaily).not.toHaveBeenCalled();
});
