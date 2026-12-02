/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/cron/refresh-lead-profile-index/route';
const mockGet = jest.fn();
const mockRefresh = jest.fn();
jest.mock('@/lib/server/crm-access', () => ({ securityDatabase: () => ({ getDocument: mockGet }) }));
jest.mock('@/lib/server/lead-profile-index-maintenance', () => ({
  refreshProfileIndexBatch: (...args: unknown[]) => mockRefresh(...args),
  ProfileIndexRefreshError: class extends Error {},
}));
const previousSecret = process.env.CRON_SECRET;
beforeEach(() => {
  jest.clearAllMocks(); process.env.CRON_SECRET = 'test-secret';
  mockGet.mockResolvedValue({ leadId: 'ready' });
  mockRefresh.mockResolvedValue({ indexRecordsWritten: 0 });
});
afterEach(() => { if (previousSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = previousSecret; });
it('does not read or mutate metadata without the cron secret', async () => {
  expect((await GET(new NextRequest('http://localhost/api/cron/refresh-lead-profile-index'))).status).toBe(401);
  expect(mockGet).not.toHaveBeenCalled(); expect(mockRefresh).not.toHaveBeenCalled();
});
it('skips safely until the index is provisioned', async () => {
  mockGet.mockRejectedValueOnce({ code: 404 });
  const result = await GET(new NextRequest('http://localhost/api/cron/refresh-lead-profile-index', { headers: { authorization: 'Bearer test-secret' } }));
  expect(result.status).toBe(200); expect(mockRefresh).not.toHaveBeenCalled();
});
it('runs the verified maintenance operation after authenticating the scheduler', async () => {
  const result = await GET(new NextRequest('http://localhost/api/cron/refresh-lead-profile-index', { headers: { authorization: 'Bearer test-secret' } }));
  expect(result.status).toBe(200); expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockRefresh).toHaveBeenCalledWith(expect.anything(), { leadId: 'ready' });
});
it('does not reactivate an index that an administrator deliberately disabled', async () => {
  mockGet.mockResolvedValueOnce({ leadId: 'disabled' });
  const result = await GET(new NextRequest('http://localhost/api/cron/refresh-lead-profile-index', { headers: { authorization: 'Bearer test-secret' } }));
  expect(result.status).toBe(200); expect(mockRefresh).not.toHaveBeenCalled();
});
it('reports an idle batch to the scheduler', async () => {
  mockRefresh.mockResolvedValueOnce({ skipped: 'No lead changes since the last checkpoint.' });
  const result = await GET(new NextRequest('http://localhost/api/cron/refresh-lead-profile-index', { headers: { authorization: 'Bearer test-secret' } }));
  expect(result.status).toBe(200);
  await expect(result.json()).resolves.toEqual({ skipped: 'No lead changes since the last checkpoint.', batches: 1 });
});
const authorized = () => GET(new NextRequest('http://localhost/api/cron/refresh-lead-profile-index', { headers: { authorization: 'Bearer test-secret' } }));
it('drains a burst of changed leads in one run, continuing from each verified checkpoint', async () => {
  mockRefresh.mockResolvedValueOnce({ scanned: 250, hasBacklog: true, checkpoint: 'c1' })
    .mockResolvedValueOnce({ scanned: 250, hasBacklog: true, checkpoint: 'c2' })
    .mockResolvedValueOnce({ scanned: 40, hasBacklog: false, checkpoint: 'c3' });
  const result = await authorized();
  expect(mockRefresh).toHaveBeenCalledTimes(3);
  expect(mockRefresh.mock.calls[1][1]).toMatchObject({ leadId: 'ready', profileUrl: 'c1' });
  expect(mockRefresh.mock.calls[2][1]).toMatchObject({ profileUrl: 'c2' });
  await expect(result.json()).resolves.toMatchObject({ hasBacklog: false, batches: 3 });
});
it('stops at the per-run batch limit and leaves the rest for the next run', async () => {
  mockRefresh.mockImplementation(async (_db: unknown, marker: { profileUrl?: string }) => ({ hasBacklog: true, checkpoint: `${marker.profileUrl ?? 'c'}+` }));
  const result = await authorized();
  expect(mockRefresh).toHaveBeenCalledTimes(20);
  await expect(result.json()).resolves.toMatchObject({ hasBacklog: true, batches: 20 });
});
