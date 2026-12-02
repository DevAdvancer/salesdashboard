import { render, screen, within } from '@testing-library/react';
import type { User } from '@/lib/types';
import { buildTargetReport, filterTargetReportForAgent } from '@/lib/utils/monthly-target-report';
import { TargetReportTable } from '@/components/target-report/target-report-table';

jest.mock('@/components/target-report/agent-payment-detail-dialog', () => ({ AgentPaymentDetailDialog: () => null }));

test('target report visibly keeps the NCR split next to AHM', () => {
  render(<TargetReportTable result={{ rows: [], unresolvedAgentIds: [],
    totals: { target: 10000, achieved: 6200, percent: 0.62, agentCount: 1 },
    branchSplits: [{ branchId: 'ncr', branchName: 'NCR', amount: 1200 }, { branchId: 'ahm', branchName: 'AHM', amount: 5000 }],
  }} />);
  expect(screen.getByText('NCR Split').closest('tr')).toHaveTextContent('$1,200');
  expect(screen.getByText('AHM Split').closest('tr')).toHaveTextContent('$5,000');
});

test('closure goals use closure progress while preserving collected amounts and personal goals', () => {
  const monthKey = '2026-11';
  const usersByAgentId = new Map<string, User>([
    ['team', { $id: 'team', name: 'Closure Team' } as User],
    ['agent', { $id: 'agent', name: 'Agent One', teamLeadId: 'team' } as User],
    ['amount', { $id: 'amount', name: 'Amount Team' } as User],
  ]);
  const stats = (achieved: number) => ({ achieved, leadCount: 0, referralExcludedCount: 0, notInterestedCount: 0 });
  const result = buildTargetReport({
    monthKey, usersByAgentId,
    agentStatsByUserId: { team: stats(950), amount: stats(500) },
    closuresByUserId: { team: 1, agent: 2, amount: 99 },
    targets: [
      { $id: 'one', monthKey, teamLeadId: 'team', teamLeadName: 'Closure Team', metric: 'closures', totalAmount: 5, createdAt: '', createdById: '' },
      { $id: 'two', monthKey, teamLeadId: 'amount', teamLeadName: 'Amount Team', totalAmount: 1000, createdAt: '', createdById: '' },
    ],
    assignmentsByTargetId: { one: [{
      $id: 'assignment', monthlyTargetId: 'one', teamLeadId: 'team', agentId: 'agent', amount: 4, createdAt: '',
    }] },
  });

  expect(result.totals).toMatchObject({
    target: 1000, achieved: 1450, percent: 0.5,
    closureProgress: { target: 5, achieved: 3, percent: 0.6 },
  });
  expect(filterTargetReportForAgent(result, 'agent').totals).toMatchObject({
    target: 0, achieved: 0, closureProgress: { target: 4, achieved: 2, percent: 0.5 },
  });

  render(<TargetReportTable result={result} />);
  const closureRow = within(screen.getByRole('row', { name: /Closure Team 5 closures/ }));
  expect(closureRow.getByText('$950')).toBeInTheDocument();
  expect(closureRow.getByText('3 closures')).toBeInTheDocument();
  expect(closureRow.getByText('60%')).toBeInTheDocument();

  const amountRow = within(screen.getByRole('row', { name: /Amount Team \$1,000/ }));
  expect(amountRow.getByText('$500')).toBeInTheDocument();
  expect(amountRow.getByText('50%')).toBeInTheDocument();
  expect(screen.getByText('$1,450')).toBeInTheDocument();
});
