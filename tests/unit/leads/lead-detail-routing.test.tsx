import { render, screen, waitFor } from '@testing-library/react';
import LeadPage from '@/app/leads/[id]/page';
import ClientPage from '@/app/client/[id]/page';
import { getLeadAction } from '@/app/actions/lead/queries';
import { getClientPaymentRecord } from '@/lib/services/client-payment-service';

const mockRouter = { replace: jest.fn(), push: jest.fn() };
const mockUser = { $id: 'admin', role: 'admin' };
const mockClient = { invalidateQueries: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, useParams: () => ({ id: 'example' }) }));
jest.mock('@tanstack/react-query', () => ({ useQueryClient: () => mockClient }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: mockUser, loading: false }) }));
jest.mock('@/components/protected-route', () => ({ ProtectedRoute: ({ children }: any) => children }));
jest.mock('@/app/actions/lead/queries', () => ({ getLeadAction: jest.fn() }));
jest.mock('@/app/actions/user', () => ({ getUsersNamesAction: async () => ({}) }));
jest.mock('@/app/actions/chat', () => ({}));
jest.mock('@/app/actions/lead-closing-branches', () => ({}));
jest.mock('@/app/actions/form-config', () => ({ getCachedFormConfigAction: async () => ({ fields: [] }) }));
jest.mock('@/lib/services/user-service', () => ({ getAssignableUsers: async () => [] }));
jest.mock('@/lib/services/lead-action-service', () => ({}));
jest.mock('@/lib/services/form-config-service', () => ({}));
jest.mock('@/lib/services/client-payment-service', () => ({ getClientPaymentRecord: jest.fn() }));
jest.mock('@/components/leads/lead-activity-timeline', () => ({ LeadActivityTimeline: () => null }));
jest.mock('@/components/leads/lead-follow-up-card', () => ({ LeadFollowUpCard: () => null }));
jest.mock('@/components/leads/lead-notes-card', () => ({ LeadNotesCard: () => null }));
jest.mock('@/components/leads/detail/lead-info-card', () => ({ LeadInfoCard: () => null }));
jest.mock('@/components/leads/detail/lead-close-dialog', () => ({ LeadCloseDialog: () => null }));
jest.mock('@/components/leads/detail/lead-assignment-card', () => ({ LeadAssignmentCard: () => null }));
jest.mock('@/components/leads/detail/lead-metadata-card', () => ({ LeadMetadataCard: () => null }));

beforeEach(() => jest.clearAllMocks());

test('a backed-out client link settles on the closed lead without loading payment data or flashing an error', async () => {
  (getLeadAction as jest.Mock).mockResolvedValue({ $id: 'example', isClosed: true, status: 'Backed Out', data: '{}' });
  const view = render(<ClientPage />);
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/leads/example'));
  expect(screen.getByText(/Loading client details/)).toBeInTheDocument();
  expect(getClientPaymentRecord).not.toHaveBeenCalled();
  view.rerender(<LeadPage />);
  expect(await screen.findByText('Closed Lead')).toBeInTheDocument();
  expect(mockRouter.replace).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(getLeadAction).toHaveBeenCalledWith('example', 'admin', { fresh: true });
});

test('a won lead replaces the URL and stays loading while the client page opens', async () => {
  (getLeadAction as jest.Mock).mockResolvedValue({ $id: 'example', isClosed: true, status: 'Won', data: '{}' });
  render(<LeadPage />);
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/client/example'));
  expect(screen.getByText(/Loading lead/)).toBeInTheDocument();
  expect(screen.queryByText(/Lead not found/)).toBeNull();
});

test('a late response cannot redirect after the user navigates away', async () => {
  let resolveLead!: (value: unknown) => void;
  const pending = new Promise(resolve => { resolveLead = resolve; });
  (getLeadAction as jest.Mock).mockReturnValueOnce(pending);
  const view = render(<LeadPage />);
  expect(getLeadAction).toHaveBeenCalledTimes(1);
  view.unmount();
  resolveLead({ $id: 'example', isClosed: true, status: 'Won', data: '{}' });
  await pending;
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});
