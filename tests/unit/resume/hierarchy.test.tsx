import { render, screen, fireEvent } from '@testing-library/react';
import ResumeHierarchyPage from '@/app/resume-hierarchy/page';
import { getAllActiveUsers } from '@/lib/services/user-service';
import { useAuth } from '@/lib/contexts/auth-context';

jest.mock('@/components/protected-route', () => ({ ProtectedRoute: ({ children }: any) => children }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: jest.fn() }));
jest.mock('@/lib/appwrite', () => ({ client: { subscribe: () => () => {} }, databases: {} }));
jest.mock('@/lib/hooks/use-is-visible', () => ({ useIsVisible: () => true }));
jest.mock('@/lib/services/branch-service', () => ({ listBranches: async () => [] }));
jest.mock('@/lib/services/user-service', () => ({ getAllActiveUsers: jest.fn() }));

it('shows Resume Senior TLs above linked TLs and retains unlinked TLs and agents', async () => {
  (useAuth as jest.Mock).mockReturnValue({ user: { $id: 'admin', role: 'admin', department: 'sales' }, isAdmin: true });
  (getAllActiveUsers as jest.Mock).mockResolvedValue([
    { $id: 'tl', name: 'Linked lead', role: 'team_lead', teamLeadId: 'senior' },
    { $id: 'agent', name: 'Linked agent', role: 'agent', teamLeadId: 'tl' },
    { $id: 'senior', name: 'Senior lead', role: 'senior_tl' },
    { $id: 'unlinked', name: 'Unlinked lead', role: 'team_lead', teamLeadId: 'unknown' },
    { $id: 'orphan', name: 'Unlinked agent', role: 'agent', teamLeadId: 'unknown' },
    { $id: 'sales', name: 'Sales lead', role: 'team_lead', department: 'sales' },
  ].map(row => ({ department: 'resume', isActive: true, branchIds: [], ...row })));

  render(<ResumeHierarchyPage />);
  expect(await screen.findByText('Senior TL')).toBeVisible();
  expect(screen.getAllByText('Linked lead')).toHaveLength(1);
  expect(screen.getByText('Linked agent')).toBeVisible();
  expect(screen.getByText('Unlinked lead')).toBeVisible();
  expect(screen.getByText('Unlinked agent')).toBeVisible();
  expect(screen.queryByText('Sales lead')).toBeNull();
  expect(getAllActiveUsers).toHaveBeenCalledWith(5000, 'resume');

  fireEvent.click(screen.getByText('Senior lead'));
  expect(screen.queryByText('Linked lead')).toBeNull();
  expect(screen.queryByText('Linked agent')).toBeNull();
  expect(screen.getByText('Unlinked lead')).toBeVisible();
});

it('shows a Senior TL their reporting teams across branches', async () => {
  const senior = { $id: 'senior', name: 'Senior lead', role: 'senior_tl', department: 'resume', branchIds: ['a'] };
  (useAuth as jest.Mock).mockReturnValue({ user: senior });
  (getAllActiveUsers as jest.Mock).mockResolvedValue([
    senior,
    { $id: 'lead', name: 'Reporting TL', role: 'team_lead', department: 'resume', teamLeadId: 'senior', branchIds: ['b'] },
    { $id: 'agent', name: 'Reporting agent', role: 'agent', department: 'resume', teamLeadId: 'lead', branchIds: ['b'] },
    { $id: 'other', name: 'Other TL', role: 'team_lead', department: 'resume', teamLeadId: 'other-senior', branchIds: ['a'] },
  ]);

  render(<ResumeHierarchyPage />);
  expect(await screen.findByText('Reporting TL')).toBeVisible();
  expect(screen.getByText('Reporting agent')).toBeVisible();
  expect(screen.queryByText('Other TL')).toBeNull();
});
