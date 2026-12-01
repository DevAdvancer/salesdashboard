import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import BetaPage from '@/app/beta/page';
import LinkedinConversationsPage from '@/app/linkedin-conversations/page';
import { getMyLinkedinConversationAccessAction } from '@/app/actions/beta';
import { addLinkedinConversationMessageAction, getLinkedinConversationAction, listLinkedinConversationsAction } from '@/app/actions/linkedin/conversations';
import { useAuth } from '@/lib/contexts/auth-context';
import { useLinkedinConversationAccess } from '@/lib/hooks/use-linkedin-conversation-access';

jest.mock('@/app/actions/beta', () => ({ getMyLinkedinConversationAccessAction: jest.fn() }));
jest.mock('@/app/actions/linkedin/conversations', () => ({
  listLinkedinConversationsAction: jest.fn(),
  getLinkedinConversationAction: jest.fn(),
  addLinkedinConversationMessageAction: jest.fn(),
}));
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: jest.fn() }));
jest.mock('@/components/protected-route', () => ({
  ProtectedRoute: ({ children, componentKey }: { children: React.ReactNode; componentKey: string }) => (
    <div data-testid="protected-route" data-component-key={componentKey}>{children}</div>
  ),
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useAuth).mockReturnValue({ user: { $id: 'agent', role: 'agent', department: 'sales', isActive: true },
    serverSessionReady: true } as never);
});

it('keeps the admin Beta page as an empty state without access controls', () => {
  render(<BetaPage />);
  expect(screen.getByTestId('protected-route')).toHaveAttribute('data-component-key', 'beta');
  expect(screen.getByRole('heading', { name: 'Beta' })).toBeInTheDocument();
  expect(screen.getByText('No new features are currently in beta.')).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(getMyLinkedinConversationAccessAction).not.toHaveBeenCalled();
});

it.each(['agent', 'team_lead', 'senior_tl', 'lead_generation'])('enables %s without a beta lookup and requires a ready CRM session', role => {
  jest.mocked(useAuth).mockReturnValue({ user: { $id: 'sender', role, department: 'sales', isActive: true },
    serverSessionReady: true } as never);
  const { result, rerender } = renderHook(() => useLinkedinConversationAccess());
  expect(result.current).toBe(true);
  expect(getMyLinkedinConversationAccessAction).not.toHaveBeenCalled();
  jest.mocked(useAuth).mockReturnValue({ user: { $id: 'sender', role, department: 'sales', isActive: true },
    serverSessionReady: false } as never);
  rerender();
  expect(result.current).toBeNull();
});

it.each([{ department: 'resume' }, { isActive: false }, { role: 'compliance' }])(
  'keeps ineligible users blocked for %s', override => {
    jest.mocked(useAuth).mockReturnValue({ user: { $id: 'agent', role: 'agent', department: 'sales', isActive: true, ...override },
      serverSessionReady: true } as never);
    const { result } = renderHook(() => useLinkedinConversationAccess());
    expect(result.current).toBe(false);
    expect(getMyLinkedinConversationAccessAction).not.toHaveBeenCalled();
  },
);

it('loads the next page on demand and saves pasted text with the Eastern date of paste', async () => {
  jest.mocked(useAuth).mockReturnValue({ user: { $id: 'agent', role: 'team_lead', department: 'sales', isActive: true },
    serverSessionReady: true } as never);
  jest.useFakeTimers().setSystemTime(new Date('2026-11-13T04:59:00Z'));
  try {
    const row = { id: 'attempt', requestId: 'request', agentId: 'agent', accountId: 'account', company: 'Vizva',
      targetUrl: 'https://www.linkedin.com/in/profile', dateSent: '2026-11-10T00:00:00Z', acceptedAt: '2026-11-12T15:00:00Z',
      withdrawnAt: null, status: 'accepted' as const, canAppend: true, agent: 'Agent' };
    const list = jest.mocked(listLinkedinConversationsAction);
    const cursor = { current: 'request', archive: null };
    list.mockResolvedValueOnce({ rows: [row], nextCursor: cursor, focused: null });
    const detail = jest.mocked(getLinkedinConversationAction);
    detail.mockResolvedValue({ conversation: row, initialText: 'Hello', messages: [] });

    render(<LinkedinConversationsPage />);
    const open = await screen.findByRole('button', { name: /Open conversation for Vizva/ });
    expect(screen.getByRole('columnheader', { name: 'Sender' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Latest 10 accepted connections' })).not.toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(1);
    expect(detail).not.toHaveBeenCalled();
    fireEvent.click(open);
    const dialog = await screen.findByRole('dialog', { name: /Vizva/ });
    expect(await within(dialog).findByText('Hello')).toBeInTheDocument();
    expect(within(dialog).queryByText('Follow-up type')).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Message date/)).not.toBeInTheDocument();
    const input = within(dialog).getByRole('textbox', { name: 'Conversation text' });
    const text = 'Agent: Hello\n\nClient: Hi';
    fireEvent.paste(input, { clipboardData: { getData: () => text } });
    fireEvent.change(input, { target: { value: text } });
    jest.setSystemTime(new Date('2026-11-13T05:01:00Z'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save conversation' }));
    await waitFor(() => expect(addLinkedinConversationMessageAction).toHaveBeenCalledWith(expect.objectContaining({
      date: '2026-11-12', direction: 'transcript', text,
    })));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    let finishPage!: (value: Awaited<ReturnType<typeof listLinkedinConversationsAction>>) => void;
    list.mockImplementationOnce(() => new Promise(resolve => { finishPage = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('status')).toHaveTextContent('Loading requests');
    expect(list).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor }));
    await act(async () => finishPage({ rows: [{ ...row, id: 'next', company: 'Next company' }], nextCursor: null, focused: null }));
    expect(screen.getByRole('row', { name: /Next company/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  } finally {
    jest.useRealTimers();
  }
});
