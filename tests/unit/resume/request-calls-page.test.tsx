import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RequestCallsPage from '@/app/request-calls/page';
import { createCallRequestAction, listMyCallRequestsAction } from '@/app/actions/call-requests';
import { REQUIRED_DOCUMENTS } from '@/lib/constants/call-request-documents';

jest.mock('@/components/protected-route', () => ({ ProtectedRoute: ({ children }: any) => children }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { $id: 'sales-agent', role: 'agent', department: 'sales' } }) }));
jest.mock('@/lib/appwrite', () => ({ COLLECTIONS: { CALL_REQUESTS: 'calls' } }));
jest.mock('@/lib/hooks/use-realtime-collection', () => ({ useRealtimeCollection: jest.fn() }));
jest.mock('@/lib/queries/leads/use-leads-query', () => ({
  useLeadsQuery: () => ({ data: { leads: [{ $id: 'lead', isClosed: true, status: 'Closed', data: JSON.stringify({ firstName: 'Sample', lastName: 'Client' }) }] } }),
}));
jest.mock('@/components/call-request-chat', () => ({ CallRequestChat: () => null }));
jest.mock('@/app/actions/call-requests', () => ({
  createCallRequestAction: jest.fn(),
  listMyCallRequestsAction: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  (listMyCallRequestsAction as jest.Mock).mockResolvedValue([]);
  (createCallRequestAction as jest.Mock).mockResolvedValue({});
});

it('requires a fresh confirmation of every document before sending a call request', async () => {
  render(<RequestCallsPage />);
  await waitFor(() => expect(listMyCallRequestsAction).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'Request Call' }));
  const dialog = within(screen.getByRole('dialog'));
  const send = dialog.getByRole('button', { name: 'Send request' });
  const items = REQUIRED_DOCUMENTS.map(doc => dialog.getByRole('checkbox', { name: doc.label }));

  expect(items).toHaveLength(14);
  expect(dialog.getByRole('status')).toHaveTextContent('0 of 14 documents checked');
  expect(send).toBeDisabled();

  items.slice(0, -1).forEach(item => fireEvent.click(item));
  expect(dialog.getByRole('status')).toHaveTextContent('13 of 14 documents checked');
  expect(send).toBeDisabled();
  fireEvent.click(send);
  expect(createCallRequestAction).not.toHaveBeenCalled();

  fireEvent.click(items[13]);
  expect(send).toBeEnabled();
  fireEvent.click(items[0]);
  expect(send).toBeDisabled();
  fireEvent.click(items[0]);
  expect(dialog.getByRole('status')).toHaveTextContent('14 of 14 documents checked');
  fireEvent.click(send);

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(createCallRequestAction).toHaveBeenCalledTimes(1);
  expect(createCallRequestAction).toHaveBeenCalledWith({
    leadId: 'lead', clientName: 'Sample Client',
    documentsChecklist: REQUIRED_DOCUMENTS.map(doc => ({ key: doc.key, label: doc.label, confirmed: true })),
  });

  fireEvent.click(screen.getByRole('button', { name: 'Request Call' }));
  expect(screen.getByRole('status')).toHaveTextContent('0 of 14 documents checked');
  expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
});

it('requires an explicit not-applicable confirmation for previous employment letters', async () => {
  render(<RequestCallsPage />);
  await waitFor(() => expect(listMyCallRequestsAction).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'Request Call' }));
  const dialog = within(screen.getByRole('dialog'));
  for (const doc of REQUIRED_DOCUMENTS.filter(doc => !doc.allowNotApplicable)) {
    fireEvent.click(dialog.getByRole('checkbox', { name: doc.label }));
  }
  const notApplicable = dialog.getByRole('checkbox', { name: 'Previous employment letters are not applicable' });
  const send = dialog.getByRole('button', { name: 'Send request' });
  expect(send).toBeDisabled();
  fireEvent.click(notApplicable);
  expect(send).toBeEnabled();
  fireEvent.click(send);

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(createCallRequestAction).toHaveBeenCalledWith(expect.objectContaining({
    documentsChecklist: expect.arrayContaining([expect.objectContaining({ key: 'previous_experience_letters', confirmed: false, notApplicable: true })]),
  }));
});
