/** @jest-environment node */
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/lead-history', () => ({ appendLeadHistory: jest.fn() }));
jest.mock('@/lib/server/linkedin-auto-withdraw', () => ({
  ...jest.requireActual('@/lib/server/linkedin-auto-withdraw'),
  applyLinkedinWithdrawals: jest.fn(), listActiveLinkedinRequests: jest.fn(), sendLinkedinWithdrawalReport: jest.fn(),
}));
jest.mock('@/lib/utils/logger', () => ({ logger: { error: jest.fn() } }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/cron/linkedin-withdrawal-reminders/route';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { appendLeadHistory } from '@/lib/server/lead-history';
import { applyLinkedinWithdrawals, listActiveLinkedinRequests, sendLinkedinWithdrawalReport } from '@/lib/server/linkedin-auto-withdraw';
import config from '@/vercel.json';

const originalSecret = process.env.CRON_SECRET;
const monday = new Date('2026-11-30T14:00:00Z');
const request = { $id: 'old-request', $createdAt: '2026-10-01T14:00:00Z', agentId: 'agent',
  accountId: 'account', company: 'Example', targetUrl: 'https://www.linkedin.com/in/example',
  status: 'sent', isActive: true, dateSent: '2026-10-01T14:00:00Z' };
const reportRow = { request: { $id: request.$id, company: request.company, targetUrl: request.targetUrl },
  agentName: 'Agent', reason: 'expired request' };
const cronRequest = (secret = 'cron-test-secret') =>
  new NextRequest('https://crm.example.com/api/cron/linkedin-withdrawal-reminders', {
    headers: { authorization: 'Bearer ' + secret },
  });
const entries = new Map<string, { actorId: string; eventType: string; payload: string }>();
const currentRequests = new Map<string, { $id: string; withdrawnAt: string }>();
const audits: Array<{ requestId: string; payload: string }> = [];
const listDocuments = jest.fn(async (_db, collection, queries: string[]) => {
  const filters = queries.map(query => JSON.parse(query));
  const field = (attribute: string) => filters.find(filter => filter.attribute === attribute)?.values;
  const rows = collection === COLLECTIONS.USERS ? [{ $id: 'agent', name: 'Agent', isActive: true }]
    : collection === COLLECTIONS.LINKEDIN_REQUESTS ? [...currentRequests.values()].filter(row => field('$id').includes(row.$id))
    : field('eventType')?.includes('REQUEST_UPDATE') ? audits.filter(row => field('requestId').includes(row.requestId))
    : [...entries.values()].filter(row => field('actorId')?.includes(row.actorId) && field('eventType')?.includes(row.eventType));
  return { total: rows.length, documents: rows };
});
const getDocument = jest.fn(async (_db, _collection, id: string) => {
  if (!entries.has(id)) throw { code: 404 };
  return entries.get(id);
});
const databases = { listDocuments, uncachedReads: { listDocuments, getDocument } };
const apply = jest.mocked(applyLinkedinWithdrawals);
const send = jest.mocked(sendLinkedinWithdrawalReport);
const list = jest.mocked(listActiveLinkedinRequests);

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(monday);
  entries.clear();
  currentRequests.clear();
  audits.length = 0;
  process.env.CRON_SECRET = 'cron-test-secret';
  (createAdminClient as jest.Mock).mockResolvedValue({ databases });
  (appendLeadHistory as jest.Mock).mockImplementation(async (_db, { id, eventType, actor, payload }) => {
    if (entries.has(id)) throw { code: 409 };
    entries.set(id, { actorId: actor.id, eventType, payload: JSON.stringify(payload) });
  });
  (list as jest.Mock).mockResolvedValue([request]);
  (apply as jest.Mock).mockImplementation(async (_db, planned) => ({ withdrawn: planned, errors: [] }));
  send.mockResolvedValue({ emailSent: true, recipientCount: 4 });
});
afterEach(() => {
  jest.useRealTimers();
  if (originalSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = originalSecret;
});

it('rejects unauthorized and out-of-window calls before accessing CRM data', async () => {
  expect((await GET(cronRequest('wrong-secret'))).status).toBe(401);
  jest.setSystemTime(new Date('2026-11-30T14:05:00Z'));
  expect(await (await GET(cronRequest())).json()).toMatchObject({ skipped: expect.any(String) });
  jest.setSystemTime(new Date('2026-12-01T14:00:00Z'));
  expect(await (await GET(cronRequest())).json()).toMatchObject({ skipped: expect.any(String) });
  expect(createAdminClient).not.toHaveBeenCalled();
});

it('resumes after the work budget, sends one Monday CSV, and skips a later invocation', async () => {
  apply.mockImplementationOnce(async (_db, planned) => {
    jest.setSystemTime(new Date('2026-11-30T14:02:31Z'));
    return { withdrawn: planned as never, errors: [] };
  });
  const pending = await GET(cronRequest());
  expect(pending.status).toBe(202);
  expect(await pending.json()).toMatchObject({ inProgress: true, completedBatches: 1 });
  expect(send).not.toHaveBeenCalled();
  expect(await (await GET(cronRequest())).json()).toMatchObject({ skipped: 'Withdrawal slot already claimed.' });

  jest.setSystemTime(new Date('2026-11-30T14:10:00Z'));
  const delivered = await GET(cronRequest());
  expect(delivered.status).toBe(200);
  expect(await delivered.json()).toMatchObject({ autoWithdrawn: 1, reportEmailSent: true });
  expect(send).toHaveBeenCalledWith(databases, [reportRow], monday, { sendEmpty: true, failedCount: 0 });
  expect(apply).toHaveBeenCalledTimes(1);
  jest.setSystemTime(new Date('2026-11-30T14:20:00Z'));
  expect(await (await GET(cronRequest())).json()).toMatchObject({ skipped: 'Report already sent.' });
  expect(send).toHaveBeenCalledTimes(1);
});

it('recovers an interrupted batch using history and live timestamps', async () => {
  const fromAudit = { ...request, $id: 'from-audit' };
  const stillPending = { ...request, $id: 'still-pending' };
  (list as jest.Mock).mockResolvedValue([request, fromAudit, stillPending]);
  apply.mockImplementationOnce(async () => {
    currentRequests.set(request.$id, { $id: request.$id, withdrawnAt: '2026-11-30T14:00:00.000+00:00' });
    audits.push({ requestId: fromAudit.$id, payload: JSON.stringify({ changes: {
      status: { to: 'withdrawn' }, withdrawnAt: { to: monday.toISOString() },
    } }) });
    throw new Error('Interrupted');
  });
  expect((await GET(cronRequest())).status).toBe(500);
  expect(entries.has('li-withdraw-2026-11-30-p-0')).toBe(true);
  expect(entries.has('li-withdraw-2026-11-30-c-0')).toBe(false);
  jest.setSystemTime(new Date('2026-11-30T14:10:00Z'));
  expect((await GET(cronRequest())).status).toBe(200);
  expect(apply.mock.calls[1][1].map(item => item.request.$id)).toEqual([stillPending.$id]);
  expect(send.mock.calls[0][1].map(item => item.request.$id)).toEqual([fromAudit.$id, request.$id, stillPending.$id]);
});

it('retries delivery from saved results without rescanning or repeating withdrawals', async () => {
  send.mockRejectedValueOnce(new Error('private SMTP details'));
  const failed = await GET(cronRequest());
  expect(failed.status).toBe(500);
  const body = await failed.json();
  expect(body).toMatchObject({ reportEmailSent: false, autoWithdrawn: 1 });
  expect(JSON.stringify(body)).not.toContain('private SMTP details');
  jest.setSystemTime(new Date('2026-11-30T14:10:00Z'));
  expect((await GET(cronRequest())).status).toBe(200);
  expect(list).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
});

it('reports all completed batches and excludes requests created after the Monday cutoff', async () => {
  const eligible = Array.from({ length: 41 }, (_, index) => ({
    ...request, $id: 'request-' + String(index).padStart(2, '0'),
  }));
  const late = { ...request, $id: 'late', $createdAt: '2026-11-30T14:00:01Z' };
  (list as jest.Mock).mockResolvedValue([late, ...eligible.toReversed()]);
  expect((await GET(cronRequest())).status).toBe(200);
  expect(apply.mock.calls.map(call => call[1].length)).toEqual([20, 20, 1]);
  expect(send.mock.calls[0][1].map(row => row.request.$id)).toEqual(eligible.map(row => row.$id));
});

it('sends a report for zero withdrawals and preserves partial failure counts', async () => {
  apply.mockResolvedValueOnce({ withdrawn: [], errors: [{ requestId: request.$id, message: 'SDK details' }] });
  const partial = await GET(cronRequest());
  expect(partial.status).toBe(500);
  expect(send).toHaveBeenCalledWith(databases, [], monday, { sendEmpty: true, failedCount: 1 });
  expect((await partial.json()).withdrawalErrors).toBe(1);
});

it('keeps the Monday start time and schedules retries at the job slot interval', () => {
  expect(config.crons.filter(cron => cron.path === '/api/cron/linkedin-withdrawal-reminders'))
    .toEqual([{ path: '/api/cron/linkedin-withdrawal-reminders', schedule: '*/10 14-23 * * 1' }]);
});
