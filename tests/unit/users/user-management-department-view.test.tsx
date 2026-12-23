import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Query } from 'appwrite';
import type { ReactNode } from 'react';
import { useUserManagement } from '@/lib/hooks/local/use-user-management';
import { buildUserDepartmentViewQueries } from '@/lib/utils/user-department-view-queries';
import { isRoleAllowedInDepartment, isResumeOnlyRole } from '@/lib/utils/user-department-roles';

const mockListDocuments = jest.fn();
const mockUseAuth = jest.fn();
const mockUpdateUserAction = jest.fn();

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => mockUseAuth() }));
jest.mock('@/lib/hooks/use-confirm-dialog', () => ({ useConfirmDialog: () => ({ confirm: jest.fn(), ConfirmDialog: () => null }) }));
jest.mock('@/lib/hooks/use-is-visible', () => ({ useIsVisible: () => false }));
jest.mock('@/lib/services/branch-service', () => ({ listBranches: jest.fn().mockResolvedValue([]) }));
jest.mock('@/lib/services/user-service', () => ({ invalidateUsersCache: jest.fn(), getTeamLeads: jest.fn().mockResolvedValue([]) }));
jest.mock('@/app/actions/user', () => ({
  createAdminAction: jest.fn(), createTeamLeadAction: jest.fn(), createAgentAction: jest.fn(),
  getCompletedUserHandoffsAction: jest.fn().mockResolvedValue([]),
  updateUserAction: (...args: unknown[]) => mockUpdateUserAction(...args),
}));
jest.mock('@/lib/appwrite', () => ({
  databases: { listDocuments: (...args: unknown[]) => mockListDocuments(...args), clearReadCacheForCollection: jest.fn() },
  client: { subscribe: jest.fn(() => jest.fn()) },
}));

// Users per department and status, as the fake users collection reports them.
const COUNTS = { sales: { active: 7, inactive: 2 }, resume: { active: 3, inactive: 1 } } as const;
const salesQuery = buildUserDepartmentViewQueries('sales')[0];
let mockSalesDocs: Record<string, unknown>[] = [];
const resumeQuery = buildUserDepartmentViewQueries('resume')[0];

function auth(activeDashboard: 'sales' | 'resume') {
  return {
    user: { $id: 'admin', name: 'Admin', email: 'a@example.com', role: 'admin', department: 'sales', branchIds: [] },
    isAdmin: true, isDeveloper: false, isTeamLead: false, isSeniorTL: false,
    isMonitor: false, isOperations: false, activeDashboard,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSalesDocs = [];
  mockListDocuments.mockImplementation(async (_db: string, _collection: string, queries: string[]) => {
    const department = queries.includes(resumeQuery) ? 'resume' : queries.includes(salesQuery) ? 'sales' : null;
    if (!department) return { documents: [], total: 999 };
    const status = queries.includes(Query.equal('isActive', false)) ? 'inactive' : 'active';
    return { documents: department === 'sales' && status === 'active' ? mockSalesDocs : [], total: COUNTS[department][status] };
  });
});

describe('Resume-only role helpers', () => {
  it('only allows Senior TL and Compliance in the resume department', () => {
    expect(isResumeOnlyRole('senior_tl')).toBe(true);
    expect(isResumeOnlyRole('compliance')).toBe(true);
    expect(isResumeOnlyRole('team_lead')).toBe(false);
    expect(isRoleAllowedInDepartment('senior_tl', 'sales')).toBe(false);
    expect(isRoleAllowedInDepartment('compliance', undefined)).toBe(false);
    expect(isRoleAllowedInDepartment('compliance', 'resume')).toBe(true);
    expect(isRoleAllowedInDepartment('agent', 'sales')).toBe(true);
  });

  it('scopes each department view to its users plus the leadership listed in both views', () => {
    expect(resumeQuery).toBe(Query.or([Query.equal('department', 'resume'),
      Query.equal('role', ['admin', 'developer', 'monitor', 'operations'])]));
    expect(buildUserDepartmentViewQueries('sales')).toEqual([
      Query.or([Query.equal('department', 'sales'), Query.isNull('department'),
        Query.equal('role', ['admin', 'developer', 'monitor', 'operations'])]),
      Query.notEqual('role', 'senior_tl'),
      Query.notEqual('role', 'compliance'),
      Query.notEqual('role', 'resume_admin'),
    ]);
  });
});

describe('useUserManagement department view', () => {
  it('offers Senior TL and Compliance only in the Resume view', async () => {
    mockUseAuth.mockReturnValue(auth('sales'));
    const { result, rerender } = renderHook(() => useUserManagement(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.canCreateSeniorTL).toBe(false);
    expect(result.current.canCreateCompliance).toBe(false);
    expect(result.current.canCreateTeamLead).toBe(true);

    mockUseAuth.mockReturnValue(auth('resume'));
    rerender();
    act(() => result.current.resetForm());
    await waitFor(() => expect(result.current.canCreateSeniorTL).toBe(true));
    expect(result.current.canCreateCompliance).toBe(true);

    // A Resume-only role picked in the Resume view is dropped when the view switches to Sales.
    act(() => result.current.setCreateRole('compliance'));
    mockUseAuth.mockReturnValue(auth('sales'));
    rerender();
    act(() => result.current.resetForm());
    await waitFor(() => expect(result.current.createRole).toBe('admin'));
  });

  it('shows only the active department counts and follows a dashboard switch', async () => {
    mockUseAuth.mockReturnValue(auth('resume'));
    const { result, rerender } = renderHook(() => useUserManagement(), { wrapper });
    await waitFor(() => expect(result.current.activeUsersTotal).toBe(COUNTS.resume.active));
    expect(result.current.inactiveUsersTotal).toBe(COUNTS.resume.inactive);
    expect(result.current.usersTotal).toBe(COUNTS.resume.active);
    // Every users-page list and count read is department scoped (the team-lead picker read is separate).
    const userListCalls = mockListDocuments.mock.calls.filter(call => !call[2].some((q: string) => q.includes('team_lead')));
    expect(userListCalls.length).toBeGreaterThan(0);
    expect(userListCalls.every(call => call[2].includes(resumeQuery))).toBe(true);

    mockUseAuth.mockReturnValue(auth('sales'));
    rerender();
    await waitFor(() => expect(result.current.activeUsersTotal).toBe(COUNTS.sales.active));
    expect(result.current.inactiveUsersTotal).toBe(COUNTS.sales.inactive);
    expect(result.current.departmentFilter).toBe('all');

    act(() => result.current.setStatusFilter('inactive'));
    await waitFor(() => expect(result.current.usersTotal).toBe(COUNTS.sales.inactive));
  });

  it('hides legacy Sales-department Senior TL and Compliance users from the Sales list', async () => {
    const doc = (id: string, role: string) => ({ $id: id, name: id, email: `${id}@example.com`, role, department: 'sales', isActive: true, branchIds: [] });
    mockSalesDocs = [doc('agent', 'agent'), doc('stl', 'senior_tl'), doc('comp', 'compliance'), doc('boss', 'admin')];
    mockUseAuth.mockReturnValue(auth('sales'));
    const { result } = renderHook(() => useUserManagement(), { wrapper });
    await waitFor(() => expect(result.current.users).toHaveLength(4));
    expect(result.current.filteredUsers.map(u => u.$id).sort()).toEqual(['agent', 'boss']);
  });

  it('blocks saving a Senior TL into the Sales department before calling the server', async () => {
    mockUseAuth.mockReturnValue(auth('resume'));
    const { result } = renderHook(() => useUserManagement(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.handleEdit({
      $id: 'stl', name: 'Senior', email: 's@example.com', role: 'senior_tl', department: 'resume', teamLeadId: null, branchIds: [],
    }));
    act(() => result.current.setEditDepartment('sales'));
    await act(async () => { await result.current.handleUpdateUser(); });
    expect(result.current.error).toBe('Senior TL, Compliance, and Resume Admin users can only be in the Resume department');
    expect(mockUpdateUserAction).not.toHaveBeenCalled();
  });
});
