import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CallsPage from '@/app/call-requests/page';
import { listCallRequestsAction, assignCallRequestAction } from '@/app/actions/call-requests';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/components/protected-route', () => ({ ProtectedRoute: ({ children }: any) => children }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { role: 'senior_tl', $id: 'senior', department: 'resume' } }) }));
jest.mock('@/lib/appwrite', () => ({ COLLECTIONS: { CALL_REQUESTS: 'calls' } }));
jest.mock('@/lib/hooks/use-realtime-collection', () => ({ useRealtimeCollection: jest.fn() }));
jest.mock('@/components/call-request-chat', () => ({ CallRequestChat: () => null }));
jest.mock('@/app/actions/call-requests', () => ({
  listCallRequestsAction: jest.fn(),
  assignCallRequestAction: jest.fn(),
  getCallRequestOptionsAction: async () => [{ role: 'senior_tl', $id: 'senior', name: 'Lead' }],
}));

it('opens an existing profile from Calls, allows self-assignment and combines status and owner filters', async () => {
  (assignCallRequestAction as jest.Mock).mockResolvedValue({ requestId: 'call', assignedToId: 'senior', assignedToName: 'Lead' });
  (listCallRequestsAction as jest.Mock).mockResolvedValue({
    rows: [{ $id: 'call', clientName: 'Example', status: 'call_done', assignedToId: null, resumeProfileId: 'profile' }],
    total: 1, pageSize: 50,
  });
  const { container } = render(<CallsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open Profile' }));
  expect(mockPush).toHaveBeenCalledWith('/resume/profile');
  expect(screen.queryByText('Create Profile')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Assign to me' }));
  expect(assignCallRequestAction).toHaveBeenCalledWith({ requestId: 'call', assignedToId: 'senior', previousOwnerId: null });
  await waitFor(() => expect(screen.queryByText('Assign to me')).toBeNull());
  expect(listCallRequestsAction).toHaveBeenCalledTimes(1);
  const [status, owner] = container.querySelectorAll('select');
  fireEvent.change(status, { target: { value: 'call_done' } });
  fireEvent.change(owner, { target: { value: 'unassigned' } });
  await waitFor(() => expect(listCallRequestsAction).toHaveBeenCalledWith('', 'call_done', 'unassigned', 0));
});
