import { config, proxy } from '@/proxy';
import { assertCrmAccessForProxy as assertCrmAccess, crmAccessEnabled, CrmAccessError } from '@/lib/server/crm-access';
import type { NextRequest } from 'next/server';
const mockCookies = { set: jest.fn(), delete: jest.fn() };
const mockNext = jest.fn((init?: { request?: { headers?: Headers } }) => { void init; return { allowed: true, cookies: mockCookies }; });
jest.mock('@/lib/server/crm-access', () => ({ assertCrmAccessForProxy: jest.fn(), crmAccessEnabled: jest.fn(),
  CRM_ACCESS_PASS_HEADER: 'x-crm-access-pass', CRM_ACCESS_COOKIE: 'crm_access',
  CrmAccessError: class extends Error { constructor(public status: number, message: string, public code: string) { super(message); } },
}));
jest.mock('next/server', () => ({ NextResponse: {
  next: (init?: { request?: { headers?: Headers } }) => mockNext(init), json: (body: unknown, options: unknown) => ({ body, options, cookies: mockCookies }),
  redirect: (url: URL) => ({ redirect: url.toString(), cookies: mockCookies }),
} }));
function request(path: string, method = 'POST', action = false, extra: Record<string, string> = {}) {
  const headers = new Headers(extra);
  if (action) headers.set('next-action', 'action-id');
  return { url: `http://localhost:5000${path}`, nextUrl: new URL(`http://localhost:5000${path}`), method,
    headers, cookies: {} } as unknown as NextRequest;
}
const forwardedHeaders = () => (mockNext.mock.calls.at(-1)?.[0]?.request?.headers) as Headers;
beforeEach(() => { jest.clearAllMocks(); (crmAccessEnabled as jest.Mock).mockReturnValue(true); });
it.each(['/api/assessment/send-email', '/api/interview/send-email', '/api/mock/send-email', '/api/leads/list'])(
  'denies direct calls to %s while attendance is blocked', async path => {
    (assertCrmAccess as jest.Mock).mockRejectedValue(new CrmAccessError(403, 'Attendance approval required', 'attendance_required'));
    expect(await proxy(request(path))).toMatchObject({ options: { status: 403 }, body: { code: 'attendance_required' } });
  },
);
it('does not bypass OTP for a server action posted to the public login page', async () => {
  (assertCrmAccess as jest.Mock).mockRejectedValue(new CrmAccessError(403, 'Verify your email', 'otp_required'));
  expect(await proxy(request('/login', 'POST', true))).toMatchObject({ options: { status: 403 } });
});
it('fails closed when access checks fail unexpectedly', async () => {
  (assertCrmAccess as jest.Mock).mockRejectedValue(new Error('backend unavailable'));
  expect(await proxy(request('/api/mock/send-email'))).toMatchObject({ options: { status: 503 } });
});
it('keeps the sign-in, verification and session-sync endpoints reachable without approving CRM access', async () => {
  expect(await proxy(request('/login', 'GET'))).toMatchObject({ allowed: true });
  expect(await proxy(request('/api/security/access'))).toMatchObject({ allowed: true });
  expect(await proxy(request('/api/auth/appwrite-session'))).toMatchObject({ allowed: true });
  expect(assertCrmAccess).not.toHaveBeenCalled();
});
it('forwards a fresh signed pass to the handler of an approved request', async () => {
  (assertCrmAccess as jest.Mock).mockResolvedValue({ pass: 'signed-pass', cookie: null });
  expect(await proxy(request('/api/leads/list', 'GET', false, { 'x-crm-access-pass': 'forged' }))).toMatchObject({ allowed: true });
  expect(forwardedHeaders().get('x-crm-access-pass')).toBe('signed-pass');
});
it('strips a browser-supplied pass on public and bypassed paths', async () => {
  for (const path of ['/login', '/api/security/access', '/api/security/changes', '/api/cron/security-cleanup']) {
    await proxy(request(path, 'GET', false, { 'x-crm-access-pass': 'forged' }));
    expect(forwardedHeaders().get('x-crm-access-pass')).toBeNull();
  }
  (crmAccessEnabled as jest.Mock).mockReturnValue(false);
  await proxy(request('/api/leads/list', 'GET', false, { 'x-crm-access-pass': 'forged' }));
  expect(forwardedHeaders().get('x-crm-access-pass')).toBeNull();
});
it('lets only the changes GET authorize in its handler while other methods still pass the proxy gate', async () => {
  expect(await proxy(request('/api/security/changes', 'GET'))).toMatchObject({ allowed: true });
  expect(assertCrmAccess).not.toHaveBeenCalled();
  (assertCrmAccess as jest.Mock).mockRejectedValue(new CrmAccessError(403, 'Verify your email', 'otp_required'));
  expect(await proxy(request('/api/security/changes', 'POST'))).toMatchObject({ options: { status: 403 } });
  expect(await proxy(request('/api/security/changes', 'POST', true))).toMatchObject({ options: { status: 403 } });
});
it('sets the signed access cookie after a full check and clears it when access is refused', async () => {
  const cookie = { name: 'crm_access', value: 'signed', options: { httpOnly: true } };
  (assertCrmAccess as jest.Mock).mockResolvedValue({ pass: null, cookie });
  await proxy(request('/leads', 'GET'));
  expect(mockCookies.set).toHaveBeenCalledWith('crm_access', 'signed', { httpOnly: true });
  (assertCrmAccess as jest.Mock).mockRejectedValue(new CrmAccessError(401, 'Please sign in again.', 'UNAUTHENTICATED'));
  await proxy(request('/leads', 'GET'));
  await proxy(request('/api/leads/list', 'GET'));
  expect(mockCookies.delete).toHaveBeenCalledTimes(2);
});
describe('proxy matcher', () => {
  // Matcher form is '/(<negative lookahead>.*)', which a plain anchored RegExp models exactly.
  const runs = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);
  it.each(['/leads', '/dashboard', '/api/leads/list', '/api/public/other', '/share/clients', '/api/security/readiness'])(
    'still gates %s', path => expect(runs(path)).toBe(true));
  it.each(['/api/appwrite/v1/databases', '/api/cron/payment-reminders', '/api/security/changes', '/api/security/access',
    '/api/auth/appwrite-session', '/share/client', '/api/public/client-card', '/downloads/x.zip', '/notification.mp3'])(
    'skips self-authorizing or static path %s', path => expect(runs(path)).toBe(false));
});

it('serves a page shell without a pass when Appwrite is unreachable, but still redirects a signed-out page', async () => {
  (assertCrmAccess as jest.Mock).mockRejectedValueOnce(new CrmAccessError(503, 'Your session could not be checked right now.', 'APPWRITE_UNAVAILABLE'));
  expect(await proxy(request('/dashboard', 'GET'))).toMatchObject({ allowed: true });
  expect(forwardedHeaders().get('x-crm-access-pass')).toBeNull();
  (assertCrmAccess as jest.Mock).mockRejectedValueOnce(new CrmAccessError(401, 'Please sign in again.', 'UNAUTHENTICATED'));
  expect(await proxy(request('/dashboard', 'GET'))).toMatchObject({ redirect: 'http://localhost:5000/login' });
  (assertCrmAccess as jest.Mock).mockRejectedValueOnce(new CrmAccessError(503, 'Unavailable', 'APPWRITE_UNAVAILABLE'));
  expect(await proxy(request('/api/leads/list', 'POST'))).toMatchObject({ options: { status: 503 } });
});
