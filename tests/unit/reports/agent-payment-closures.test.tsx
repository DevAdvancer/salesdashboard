import { render, screen } from '@testing-library/react';
import { AgentPaymentDetailDialog } from '@/components/target-report/agent-payment-detail-dialog';

jest.mock('@/app/actions/agent-payment-details', () => ({
  getAgentPaymentDetailsAction: async () => ({
    totalAmount: 1500, upfrontTotal: 1500, technicalAndFollowupsTotal: 0, registrationTotal: 199,
    registrations: [{ candidateName: 'Registered client', amount: 199, leadId: 'one' }],
    nonUpfront: [{ candidateName: 'Non-Upfront client', amount: 0, leadId: 'two' }],
    upfront: [{ candidateName: 'Upfront client', amount: 1500, leadId: 'three' }],
    technicalAndFollowups: [], bgc: [], other: [],
  }),
}));

test('the payment popup shows both closures and the registration receipt separately from revenue', async () => {
  render(<AgentPaymentDetailDialog open onOpenChange={jest.fn()} actorId="admin" agentId="agent"
    agentName="Agent" monthKey="2026-12" />);
  expect(await screen.findByText('Closures · 2')).toBeInTheDocument();
  expect(screen.getByText('Registered client').closest('tr')).toHaveTextContent('$199');
  expect(screen.getByText('Non-Upfront client').closest('tr')).toHaveTextContent('$0');
  expect(screen.getByText('Total Amount').parentElement?.parentElement).toHaveTextContent('$1,500');
  expect(screen.queryByText('$1,699')).not.toBeInTheDocument();
});
