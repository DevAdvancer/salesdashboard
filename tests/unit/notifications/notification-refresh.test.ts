/** @jest-environment node */
import { listNotificationsAction, refreshNotificationsAction } from '@/app/actions/sop';

const rows = new Map<string, Record<string, unknown>>();
const mockCached = jest.fn(); const mockUncached = jest.fn(); const mockClear = jest.fn(); const mockFilter = jest.fn();
let cachedList: { total: number; documents: Record<string, unknown>[] } | null = null;
const live = () => {
  const documents = [...rows.values()];
  return { total: documents.length, documents: [...documents].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 100) };
};
jest.mock('@/lib/server/current-user', () => ({ assertAuthenticatedUserId: jest.fn(async () => {}) }));
jest.mock('@/lib/server/payment-reminder-notifications', () => ({
  isPaymentReminder: (row: { type: string }) => row.type === 'CLIENT_PAYMENT_STALE',
  filterResolvedPaymentReminders: (...args: unknown[]) => mockFilter(...args),
}));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: async () => ({ databases: {
  getDocument: async () => ({ $id: 'me', role: 'agent', department: 'sales', isActive: true }),
  listDocuments: (...args: unknown[]) => mockCached(...args),
  uncachedReads: { getDocument: async () => ({ $id: 'me', role: 'agent', isActive: true }), listDocuments: (...args: unknown[]) => mockUncached(...args) },
  clearReadCacheForCollection: (...args: unknown[]) => mockClear(...args),
} }) }));

const add = (id: string, at: string, extra: Record<string, unknown> = {}) =>
  rows.set(id, { $id: id, recipientId: 'me', type: 'lead_assignment', createdAt: at, $updatedAt: at, readAt: null, ...extra });

beforeEach(() => {
  rows.clear(); cachedList = null; jest.clearAllMocks();
  mockFilter.mockImplementation(async (_db, list) => list);
  mockCached.mockImplementation(async () => (cachedList ??= live()));
  mockClear.mockImplementation(() => { cachedList = null; });
  mockUncached.mockImplementation(async () => {
    const documents = [...rows.values()].sort((a, b) => String(b.$updatedAt).localeCompare(String(a.$updatedAt)));
    return { total: documents.length, documents: documents.slice(0, 1) };
  });
  add('a', '2026-12-01T10:00:00Z'); add('b', '2026-12-02T10:00:00Z');
});
const ids = (list: { $id: string }[] | null) => list?.map(row => row.$id);

it('returns the whole list first, then nothing but the marker while nothing changes', async () => {
  const first = await refreshNotificationsAction('me');
  expect(ids(first.notifications)).toEqual(['b', 'a']);
  mockCached.mockClear();
  expect(await refreshNotificationsAction('me', first.marker)).toEqual({ marker: first.marker, notifications: null });
  expect(mockCached).not.toHaveBeenCalled();
});

it.each([
  ['a new notification', () => add('c', '2026-12-03T10:00:00Z'), ['c', 'b', 'a']],
  ['one marked read elsewhere', () => add('a', '2026-12-01T10:00:00Z', { readAt: 'x', $updatedAt: '2026-12-04T10:00:00Z' }), ['b', 'a']],
  ['one deleted elsewhere', () => rows.delete('a'), ['b']],
  ['the newest deleted elsewhere', () => rows.delete('b'), ['a']],
  ['all cleared elsewhere', () => rows.clear(), []],
])('reloads after %s, even when this server still holds the old list', async (_name, change, expected) => {
  const first = await refreshNotificationsAction('me');
  change();
  const next = await refreshNotificationsAction('me', first.marker);
  expect(ids(next.notifications)).toEqual(expected);
  expect(next.marker).not.toBe(first.marker);
});

it('always checks payment reminders in full, because payments resolve them', async () => {
  add('p', '2026-12-05T10:00:00Z', { type: 'CLIENT_PAYMENT_STALE' });
  const first = await refreshNotificationsAction('me');
  expect(first.marker).toBeNull();
  mockFilter.mockImplementation(async (_db, list) => list.filter((row: { $id: string }) => row.$id !== 'p'));
  expect(ids((await refreshNotificationsAction('me', first.marker)).notifications)).toEqual(['b', 'a']);
});

it('still loads the list when the change check fails', async () => {
  mockUncached.mockRejectedValue(new Error('down'));
  const result = await refreshNotificationsAction('me', 'old-marker');
  expect(ids(result.notifications)).toEqual(['b', 'a']);
  expect(result.marker).toBeNull();
  expect(ids(await listNotificationsAction('me'))).toEqual(['b', 'a']);
});
