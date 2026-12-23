import { listNotifications } from '@/lib/services/sop-service';
import { refreshNotificationsAction } from '@/app/actions/sop';

jest.mock('@/app/actions/sop', () => ({ refreshNotificationsAction: jest.fn() }));
const action = refreshNotificationsAction as jest.Mock;

it('reuses the last list when unchanged, never across users', async () => {
  const rows = [{ $id: 'a' }];
  action.mockResolvedValueOnce({ marker: 'm1', notifications: rows });
  expect(await listNotifications('u1', { forceRefresh: true })).toBe(rows);
  action.mockResolvedValueOnce({ marker: 'm1', notifications: null });
  expect(await listNotifications('u1', { forceRefresh: true })).toBe(rows);
  expect(action).toHaveBeenLastCalledWith('u1', 'm1');
  action.mockResolvedValueOnce({ marker: null, notifications: [] });
  expect(await listNotifications('u2', { forceRefresh: true })).toEqual([]);
  expect(action).toHaveBeenLastCalledWith('u2', undefined);
  action.mockResolvedValueOnce({ marker: 'm1', notifications: rows });
  await listNotifications('u1', { forceRefresh: true });
  expect(action).toHaveBeenLastCalledWith('u1', undefined);
});
