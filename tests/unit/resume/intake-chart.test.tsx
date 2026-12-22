import { fireEvent, render, screen, within } from '@testing-library/react';
import { ResumeIntakeChart } from '@/components/resume-dashboard/resume-intake-chart';

it('opens the counts for the selected source and omits people with no profiles from that source', () => {
  render(<ResumeIntakeChart loading={false} intake={{
    fromCalls: 2,
    created: 1,
    people: [
      { personId: 'first', name: 'Alex Lee', fromCalls: 2, created: 0 },
      { personId: 'second', name: 'Sam Rao', fromCalls: 0, created: 1 },
    ],
  }} />);
  fireEvent.click(screen.getByRole('button', { name: /From Sales Calls, 2 profiles/ }));
  const counts = within(screen.getByRole('dialog', { name: 'From Sales Calls' }));
  expect(counts.getByRole('row', { name: 'Alex Lee 2' })).toBeInTheDocument();
  expect(counts.queryByText('Sam Rao')).toBeNull();
  fireEvent.click(counts.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: /Created Manually, 1 profiles/ }));
  expect(within(screen.getByRole('dialog')).getByRole('row', { name: 'Sam Rao 1' })).toBeInTheDocument();
});
