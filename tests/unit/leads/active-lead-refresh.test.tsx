import { act, renderHook, waitFor } from '@testing-library/react';
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { makeQueryClient } from '@/lib/queries/client';
import { queryKeys } from '@/lib/queries/keys';
import { useLeadsQuery } from '@/lib/queries/leads/use-leads-query';

jest.mock('@/lib/queries/leads/use-lead-change-refresh', () => ({ wantsFreshLeadRead: () => false }));

test('returning to an active search replaces a cached Interested lead closed elsewhere', async () => {
  const client = makeQueryClient();
  const filters = { isClosed: false, searchQuery: 'example' };
  const key = queryKeys.leads.list('agent:agent', filters, 1, 10);
  client.setQueryData(key, { leads: [{ $id: 'one', status: 'Interested' }], total: 1 });
  const originalFetch = global.fetch;
  const current = { leads: [], total: 0 };
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => current });
  try {
    const { result, unmount } = renderHook(() => useLeadsQuery({
      userId: 'agent', role: 'agent', filters, page: 1, pageSize: 10,
    }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    await waitFor(() => expect(result.current.data).toEqual(current));
    expect(client.getQueryData(key)).toEqual(current);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    unmount();
  } finally {
    global.fetch = originalFetch;
    client.clear();
  }
});

test('rapid tab returns share a delayed check that removes a remotely closed lead', async () => {
  jest.useFakeTimers();
  const client = makeQueryClient();
  const originalFetch = global.fetch;
  const open = { leads: [{ $id: 'one' }], total: 1 };
  const closed = { leads: [], total: 0 };
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => open })
    .mockResolvedValue({ ok: true, json: async () => closed });
  const { result, unmount } = renderHook(() => useLeadsQuery({
    userId: 'agent', role: 'agent', filters: { isClosed: false }, page: 1, pageSize: 10,
  }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  const returnToTab = () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  };
  try {
    await waitFor(() => expect(result.current.data).toEqual(open));
    const deadline = result.current.dataUpdatedAt + 10_000;
    act(() => {
      returnToTab();
      returnToTab();
      jest.advanceTimersByTime(deadline - Date.now() - 1);
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(2); });
    await waitFor(() => expect(result.current.data).toEqual(closed));
    expect(global.fetch).toHaveBeenCalledTimes(2);
    act(returnToTab);
    await act(async () => { await client.invalidateQueries({ queryKey: ['leads', 'list'] }); });
    expect(global.fetch).toHaveBeenCalledTimes(3);
    await act(async () => { await jest.advanceTimersByTimeAsync(11_000); });
    expect(global.fetch).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
    focusManager.setFocused(undefined);
    global.fetch = originalFetch;
    client.clear();
    jest.useRealTimers();
  }
});
