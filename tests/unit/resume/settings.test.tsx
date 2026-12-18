import { render, screen, act } from '@testing-library/react';
import SettingsPage from '@/app/settings/page';
import { useAuth } from '@/lib/contexts/auth-context';
import { getReportEmailSettingsAction } from '@/app/actions/report-email-settings';

jest.mock('next/navigation', () => ({ useRouter: () => ({}) }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: jest.fn() }));
jest.mock('@/components/protected-route', () => ({ ProtectedRoute: ({ children }: any) => children }));
jest.mock('@/components/settings/target-email-sender', () => ({ TargetEmailSender: () => 'Send Target Emails' }));
jest.mock('@/components/settings/workspace-theme', () => ({ WorkspaceTheme: () => null }));
jest.mock('@/app/actions/report-email-settings', () => ({ getReportEmailSettingsAction: jest.fn(async () => []) }));
jest.mock('@/app/actions/profile', () => ({}));
jest.mock('@/lib/appwrite', () => ({}));
jest.mock('@/lib/services/branch-service', () => ({}));
jest.mock('@/components/ui/use-toast', () => {
  const toast = jest.fn();
  return { useToast: () => ({ toast }) };
});

it('loads the separate recipient list for the active workspace and keeps target emails in Sales', async () => {
  const user = { role: 'admin', email: 'abhirupvizva@gmail.com', name: 'Owner' };
  const dashboard = (activeDashboard: string) => (useAuth as jest.Mock).mockReturnValue({ user, activeDashboard });
  dashboard('resume');
  let rerender: ReturnType<typeof render>['rerender'];
  await act(async () => { ({ rerender } = render(<SettingsPage />)); });
  expect(screen.queryByText('Send Target Emails')).toBeNull();
  expect(screen.getByText('Scheduled report emails')).toBeTruthy();
  expect(getReportEmailSettingsAction).toHaveBeenLastCalledWith('resume');
  dashboard('sales');
  await act(async () => rerender(<SettingsPage />));
  expect(screen.getByText('Scheduled report emails')).toBeTruthy();
  expect(screen.getByText('Send Target Emails')).toBeTruthy();
  expect(getReportEmailSettingsAction).toHaveBeenLastCalledWith('sales');
  dashboard('resume');
  await act(async () => rerender(<SettingsPage />));
  expect(screen.getByText('Scheduled report emails')).toBeTruthy();
  expect(screen.queryByText('Send Target Emails')).toBeNull();
  expect(getReportEmailSettingsAction).toHaveBeenLastCalledWith('resume');
});
