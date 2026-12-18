import { act, render, renderHook, screen } from '@testing-library/react';
import { AuthProvider, useAuth } from '@/lib/contexts/auth-context';
import { CrmSecurityGate } from '@/components/crm-security-gate';
import { account, databases } from '@/lib/appwrite';

jest.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }));
jest.mock('@/lib/utils/appwrite-presences', () => ({ deleteAppwritePresence: async () => {} }));
jest.mock('@/lib/utils/web-push-client', () => ({ disableWebPush: async () => {} }));
jest.mock('@/components/native-mfa-gate', () => ({ NativeMfaGate: () => <div>Verify MFA</div> }));
jest.mock('@/lib/appwrite', () => ({
  account: { get: jest.fn(), createJWT: jest.fn(), deleteSession: jest.fn() }, databases: { getDocument: jest.fn() },
}));

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const access = '/api/security/access';
const bridge = '/api/auth/appwrite-session';
const allowed = { state: 'allowed', dateKey: '2026-12-18' };
const originalFetch = global.fetch;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  sessionStorage.setItem('crm.lastServerSessionSyncAt', String(Date.now()));
});
afterEach(() => {
  sessionStorage.clear();
  global.fetch = originalFetch;
  jest.useRealTimers();
});

async function wakeTab(jwtMs: number, postMs: number, unauthorizedMs: number, state = 'allowed') {
  let checks = 0;
  const calls: string[] = [];
  (account.createJWT as jest.Mock).mockImplementation(async () => {
    await wait(jwtMs);
    return { jwt: 'test' };
  });
  global.fetch = jest.fn(async (url: string, options?: RequestInit) => {
    if (url === access + '?view=bootstrap') {
      return { ok: true, json: async () => ({ user: { $id: 'agent', role: 'agent' }, status: allowed }) };
    }
    calls.push(String(url));
    if (url === bridge && options?.method === 'POST') {
      await wait(postMs);
      return { ok: true };
    }
    if (url !== access) throw new Error('Unexpected request');
    if (++checks === 1) {
      await wait(unauthorizedMs);
      return { status: 401, ok: false, json: async () => ({}) };
    }
    return { status: 200, ok: true, json: async () => ({ ...allowed, state }) };
  }) as any;
  render(<AuthProvider><CrmSecurityGate>Private dashboard</CrmSecurityGate></AuthProvider>);
  await advance(0);
  expect(screen.getByText('Private dashboard')).toBeInTheDocument();
  sessionStorage.clear();
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('crm-access-recheck'));
    window.dispatchEvent(new Event('crm-access-recheck'));
  });
  return calls;
}

it.each([[8000, 7000, 100], [100, 100, 500]])(
  'shares one renewal with focus when JWT takes %i ms, POST %i ms and 401 %i ms',
  async (jwt, post, unauthorized) => {
    const calls = await wakeTab(jwt, post, unauthorized);
    await advance(16_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Private dashboard')).toBeInTheDocument();
    expect(account.createJWT).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([access, bridge, access]);
    expect(account.get).not.toHaveBeenCalled();
    expect(databases.getDocument).not.toHaveBeenCalled();
  },
);

it('requires the fresh server MFA decision before resuming subscriptions', async () => {
  const resumed = jest.fn();
  window.addEventListener('crm-session-restored', resumed);
  try {
    await wakeTab(100, 100, 10, 'mfa_required');
    await advance(300);
    expect(screen.getByText('Verify MFA')).toBeInTheDocument();
    expect(screen.queryByText('Private dashboard')).toBeNull();
    expect(resumed).not.toHaveBeenCalled();
  } finally { window.removeEventListener('crm-session-restored', resumed); }
});

it('cannot restore a cleared cookie when token creation completes after sign-out', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    user: { $id: 'agent', role: 'agent' }, status: allowed,
  }) });
  (account.deleteSession as jest.Mock).mockResolvedValue({});
  (account.createJWT as jest.Mock).mockImplementation(async () => {
    await wait(1000);
    return { jwt: 'obsolete' };
  });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
  await advance(0);
  const recovery = result.current.recoverServerSession().catch(() => undefined);
  await advance(1);
  expect(account.createJWT).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.logout(); });
  await advance(1100);
  await recovery;
  expect(result.current.user).toBeNull();
  expect(result.current.serverSessionReady).toBe(false);
  expect((fetch as jest.Mock).mock.calls.filter(([url]) => url === bridge).map(([, init]) => init.method)).toEqual(['DELETE']);
});

it.each([
  [20_000, 100, 'Appwrite took too long', [access]],
  [100, 20_000, 'CRM took too long', [access, bridge]],
] as const)('blocks access on a stalled step (%i ms JWT, %i ms POST) and ignores late results', async (jwt, post, message, expected) => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const calls = await wakeTab(jwt, post, 10);
    await advance(16_000);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByText('Private dashboard')).toBeNull();
    await advance(10_000);
    expect(calls).toEqual(expected);
    expect(account.createJWT).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('crm.lastServerSessionSyncAt')).toBeNull();
    expect(screen.queryByText('Private dashboard')).toBeNull();
    if (post > 15_000) {
      const request = (fetch as jest.Mock).mock.calls.find(([url]) => url === bridge);
      expect(request[1].signal.aborted).toBe(true);
    }
  } finally { error.mockRestore(); }
});
