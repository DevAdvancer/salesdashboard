import type { Department, UserRole } from '@/lib/types';

/** Roles that exist only in the Resume department. */
export const RESUME_ONLY_ROLES = ['senior_tl', 'compliance', 'resume_admin'] as const satisfies readonly UserRole[];

/** Roles that can switch dashboards and are listed in both department views. */
export const DASHBOARD_LEADERSHIP_ROLES = ['admin', 'developer', 'monitor', 'operations'] as const satisfies readonly UserRole[];

export function isResumeOnlyRole(role: string | null | undefined): boolean {
  return (RESUME_ONLY_ROLES as readonly string[]).includes(role ?? '');
}

export function isRoleAllowedInDepartment(role: string | null | undefined, department: Department | null | undefined): boolean {
  return !isResumeOnlyRole(role) || department === 'resume';
}

export const RESUME_ONLY_ROLE_ERROR = 'Senior TL, Compliance, and Resume Admin users can only be in the Resume department';

