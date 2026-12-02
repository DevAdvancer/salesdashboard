import { Query } from 'appwrite';
import type { Department } from '@/lib/types';
import { DASHBOARD_LEADERSHIP_ROLES, RESUME_ONLY_ROLES } from '@/lib/utils/user-department-roles';

/**
 * Users-collection queries for one department view of the Users page. They
 * match the rows the page lists: that department's users (legacy docs without
 * a department count as sales) plus the leadership roles shown in both views.
 * Resume-only roles never appear in the Sales view, whatever their department.
 */
export function buildUserDepartmentViewQueries(department: Department): string[] {
  const leadership = Query.equal('role', [...DASHBOARD_LEADERSHIP_ROLES]);
  return department === 'resume'
    ? [Query.or([Query.equal('department', 'resume'), leadership])]
    : [
      Query.or([Query.equal('department', 'sales'), Query.isNull('department'), leadership]),
      ...RESUME_ONLY_ROLES.map(role => Query.notEqual('role', role)),
    ];
}
