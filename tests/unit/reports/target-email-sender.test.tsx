import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { TargetEmailSender } from '@/components/settings/target-email-sender';
import { sendTargetEmailToPersonAction } from '@/app/actions/report-email-settings';

jest.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock('@/app/actions/report-email-settings', () => ({
  listTargetEmailRecipientsAction: async () => ['Alice', 'Bob'].map(name => ({
    targetId: 'team', userId: name.toLowerCase(), name, email: name + '@example.com',
    metric: 'closures', amount: 5, teamLeadName: 'Manager', isTeamLead: false,
  })),
  sendTargetEmailToPersonAction: jest.fn(),
}));

test('single send and resend affect only the confirmed person and bulk skips them', async () => {
  const send = jest.mocked(sendTargetEmailToPersonAction).mockResolvedValue(true);
  render(<TargetEmailSender enabled />);
  fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-12' } });
  fireEvent.click(screen.getByText('Load people'));
  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
  await click('Send target to Bob');
  expect(screen.getByText(/December 2026 target only to Bob/)).toBeInTheDocument();
  await click('Cancel');
  expect(send).not.toHaveBeenCalled();
  for (const action of ['Send', 'Resend']) {
    await click(action + ' target to Bob');
    await click('Send to this person');
    await screen.findByText('Sent 1 of 2');
  }
  expect(send).toHaveBeenCalledTimes(2);
  for (const [input] of send.mock.calls) {
    expect(input).toEqual({ targetId: 'team', userId: 'bob', monthKey: '2026-12' });
  }
  await click('Send remaining');
  await click('Send 1 email');
  await screen.findByText('Sent 2 of 2');
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenLastCalledWith({ targetId: 'team', userId: 'alice', monthKey: '2026-12' });
  expect(screen.getByRole('button', { name: 'Resend target to Bob' })).toBeEnabled();
});
