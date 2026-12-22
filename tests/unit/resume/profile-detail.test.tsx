import { render, screen, fireEvent, act } from '@testing-library/react';
import { ResumeProfileDetail } from '@/components/resume/resume-profile-detail';
import { submitResumeForApprovalAction, updateComplianceStatusAction, updateResumeProfileAction } from '@/app/actions/resume-profiles';
import { RESUME_PROFILE_STAGES } from '@/lib/types';
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { role: 'team_lead' } }) }));
jest.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock('@/app/actions/resume-profiles', () => ({ submitResumeForApprovalAction: jest.fn(), updateComplianceStatusAction: jest.fn(), updateResumeProfileAction: jest.fn() }));
const profile = { $id: 'p', candidateName: 'Example', stage: RESUME_PROFILE_STAGES[3], createdAt: '2026-12-01T15:00:00Z', complianceStatus: 'pending' };
it('shows immediate feedback, blocks double decisions and replaces the pending banner without a reload', async () => {
  let finish!: (value: unknown) => void;
  (updateComplianceStatusAction as jest.Mock).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<ResumeProfileDetail mode="compliance" initialProfile={profile} assignableUsers={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Approve Profile' }));
  const busy = screen.getByRole('button', { name: /Approving/ });
  expect(busy).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reject Profile' })).toBeDisabled();
  fireEvent.click(busy);
  expect(updateComplianceStatusAction).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ...profile, complianceStatus: 'approved' }));
  expect(screen.getByText('Compliance Approved')).toBeInTheDocument();
  expect(screen.queryByText('Pending Compliance Approval')).toBeNull();
});
it('keeps the pending review available after an error', async () => {
  (updateComplianceStatusAction as jest.Mock).mockRejectedValueOnce(new Error('Offline'));
  render(<ResumeProfileDetail mode="compliance" initialProfile={profile} assignableUsers={[]} />);
  fireEvent.click(screen.getByText('Approve Profile'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
  expect(screen.getByText('Approve Profile')).toBeEnabled();
});
it('shows six unnumbered stages with their SLA and unlocks Marketing after saving Modification/Approval', async () => {
  const approved = { ...profile, complianceStatus: 'approved' };
  (updateResumeProfileAction as jest.Mock).mockResolvedValue({ ...approved, stage: RESUME_PROFILE_STAGES[4] });
  render(<ResumeProfileDetail initialProfile={approved} assignableUsers={[]} />);
  fireEvent.click(screen.getByText('Edit'));
  const stages = screen.getAllByRole('radio');
  expect(stages).toHaveLength(6);
  expect(stages.map(radio => radio.closest('label')?.textContent)).toEqual([
    'Tenure makingSLA · 2 hours', 'ApprovalSLA · 1 hour', 'FormattingSLA · 3 hours',
    'SentSLA · 1 hour', 'Modification/ApprovalSLA · 24 hours', 'StalledSLA · No SLA',
  ]);
  expect(stages[3]).toBeChecked();
  fireEvent.click(stages[4]);
  expect(screen.getByText('Move to Marketing')).toBeDisabled();
  await act(async () => { fireEvent.click(screen.getByText('Save Changes')); });
  expect(screen.getByText('Move to Marketing')).toBeEnabled();
  expect(updateResumeProfileAction).toHaveBeenCalledWith(expect.objectContaining({ stage: RESUME_PROFILE_STAGES[4] }));
});

it('keeps a legacy Doc Missing profile paused until a new stage is chosen', () => {
  render(<ResumeProfileDetail initialProfile={{ ...profile, stage: 'Doc Missing', complianceStatus: 'approved' }} assignableUsers={[]} />);
  expect(screen.getByText('Paused')).toBeVisible();
  fireEvent.click(screen.getByText('Edit'));
  fireEvent.click(screen.getByRole('radio', { name: /Tenure making/ }));
  expect(screen.getByText('Selected stage SLA')).toBeVisible();
  expect(screen.getByText('2 hours')).toBeVisible();
});

it('offers Send for Approval before review and hides profile editing after Marketing', async () => {
  const draft = { ...profile, stage: 'Tenure making', complianceStatus: null };
  const { unmount } = render(<ResumeProfileDetail initialProfile={draft} assignableUsers={[]} />);
  (submitResumeForApprovalAction as jest.Mock).mockResolvedValue({ ...draft, stage: 'Approval', complianceStatus: 'pending' });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send for Approval' })));
  expect(screen.getByRole('button', { name: 'Awaiting Approval' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  unmount();

  render(<ResumeProfileDetail initialProfile={{ ...draft, movedToMarketing: true, complianceStatus: 'approved' }} assignableUsers={[]} />);
  expect(screen.getByText('In Marketing')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
});
