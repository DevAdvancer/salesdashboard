import { fireEvent, render, screen, within } from '@testing-library/react';
import TechnicalPayments from '@/app/technical-payments/page';

jest.mock('@/lib/contexts/auth-context', () => {
  const user = { $id: 'admin' };
  return { useAuth: () => ({ user, isAdmin: true }) };
});
jest.mock('@/components/protected-route', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/lib/hooks/use-current-month-bounds', () => ({
  useCurrentMonthBounds: () => ({ today: '2026-12-08', leadsFromIso: '2026-12-02', isLoading: false }),
}));
jest.mock('@/lib/utils/est-date', () => ({
  getTodayEst: () => '2026-12-08',
  getMonthStartEst: () => '2026-12-01',
}));
jest.mock('@/app/actions/technical-payments', () => ({
  listTechnicalPaymentsAction: async () => [
    { $id: 'early', createdAt: '2026-12-02T17:00:00Z', type: 'assessment', amount: 105,
      leadId: 'early', leadName: 'Early payment', userName: 'Agent' },
    { $id: 'late', createdAt: '2026-12-09T04:59:59Z', type: 'interview', amount: 500,
      leadId: 'late', leadName: 'Late payment', userName: 'Agent' },
    { $id: 'outside', createdAt: '2026-12-09T05:00:00Z', type: 'interview', amount: 200,
      leadId: 'outside', leadName: 'Outside range', userName: 'Agent' },
  ],
}));

test('date pickers constrain each other and apply the selected Eastern transaction range', async () => {
  render(<TechnicalPayments />);
  expect(await screen.findByText('2 transactions in range')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Start date, Dec 2, 2026' }));
  const calendar = within(screen.getByRole('dialog', { name: 'Choose date' }));
  expect(calendar.getByRole('button', { name: 'Dec 9, 2026' })).toBeDisabled();
  fireEvent.click(calendar.getByRole('button', { name: 'Dec 8, 2026' }));
  expect(screen.getByText('Late payment')).toBeInTheDocument();
  expect(screen.queryByText('Early payment')).not.toBeInTheDocument();
  expect(screen.queryByText('Outside range')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'End date, Dec 8, 2026' }));
  expect(within(screen.getByRole('dialog', { name: 'Choose date' }))
    .getByRole('button', { name: 'Dec 7, 2026' })).toBeDisabled();
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Choose date' })).getByRole('button', { name: 'Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'All Time' }));
  expect(screen.getByText('3 transactions in range')).toBeInTheDocument();
});
