import { render, screen, within } from '@testing-library/react';
import ResumeReportsPage from '@/app/resume-reports/page';
import { getResumeReportsAction } from '@/app/actions/resume-reports';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { getResumeIntake, resumeReportUserIds } from '@/lib/server/resume-report-scope';

jest.mock('@/components/protected-route', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/dashboard/dashboard-date-range', () => ({ DashboardDateRange: () => null }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/current-user', () => ({ getAuthenticatedUserDoc: jest.fn() }));
jest.mock('@/lib/server/resume-report-scope', () => ({
  getResumeIntake: jest.fn(),
  resumeReportUserIds: jest.fn(),
}));

it('joins intake and completion metrics by person ID and displays intake-only contributors', async () => {
  const ids = ['first', 'second', 'intake-only'];
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'team-lead', role: 'team_lead', department: 'resume' });
  (resumeReportUserIds as jest.Mock).mockResolvedValue(ids);
  (getResumeIntake as jest.Mock).mockResolvedValue({
    fromCalls: 2,
    created: 4,
    people: [
      { personId: 'first', name: 'Alex Lee', fromCalls: 2, fromResumeAdmin: 0, created: 0 },
      { personId: 'second', name: 'Alex Lee', fromCalls: 0, fromResumeAdmin: 1, created: 1 },
      { personId: 'intake-only', name: 'Sam Rao', fromCalls: 0, fromResumeAdmin: 0, created: 3 },
    ],
  });
  const listDocuments = jest.fn(async (_database, collection) => collection === COLLECTIONS.CALL_REQUESTS
    ? { total: 1, documents: [{ assignedToId: 'first', assignedToName: 'Alex Lee' }] }
    : { total: 1, documents: [{
      assignedToId: 'second', assignedToName: 'Alex Lee',
      complianceApprovedAt: '2026-12-22T14:00:00Z', marketingMovedAt: '2026-12-22T14:05:00Z',
    }] });
  (createAdminClient as jest.Mock).mockResolvedValue({ databases: { listDocuments } });

  const report = await getResumeReportsAction('2026-12-22T05:00:00Z', '2026-12-23T04:59:59Z');
  expect(report.agentReports.map(person => person.personId)).toEqual(['second', 'first', 'intake-only']);
  expect(getResumeIntake).toHaveBeenCalledWith({ listDocuments }, ids, '2026-12-22T05:00:00Z', '2026-12-23T04:59:59Z');

  render(<ResumeReportsPage />);
  const table = within(await screen.findByRole('table', { name: 'Team Performance' }));
  expect(table.getByRole('columnheader', { name: 'From Sales Calls' })).toBeVisible();
  expect(table.getByRole('columnheader', { name: 'Created Manually' })).toBeVisible();
  expect(table.getByRole('row', { name: 'Alex Lee 1 2 0 0 0 N/A' })).toBeVisible();
  expect(table.getByRole('row', { name: 'Alex Lee 0 0 1 1 1 0h 5m' })).toBeVisible();
  expect(table.getByRole('row', { name: 'Sam Rao 0 0 0 3 0 N/A' })).toBeVisible();
  expect(screen.queryByText('New Resume Profiles')).toBeNull();
});

it('shows the report columns when the selected dates have no activity', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ $id: 'agent', role: 'agent', department: 'resume' });
  (resumeReportUserIds as jest.Mock).mockResolvedValue(['agent']);
  (getResumeIntake as jest.Mock).mockResolvedValue({ fromCalls: 0, created: 0, people: [] });
  (createAdminClient as jest.Mock).mockResolvedValue({
    databases: { listDocuments: jest.fn(async () => ({ total: 0, documents: [] })) },
  });

  render(<ResumeReportsPage />);
  const table = within(await screen.findByRole('table', { name: 'Team Performance' }));
  expect(table.getByRole('columnheader', { name: 'From Sales Calls' })).toBeVisible();
  expect(table.getByRole('columnheader', { name: 'Created Manually' })).toBeVisible();
  expect(table.getByText('No data found for this date range.')).toBeVisible();
});
