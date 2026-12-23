'use server';

import { ID, Permission, Query, Role } from 'node-appwrite';
import { createAdminClient, createSessionClient } from '@/lib/server/appwrite';
import { assertAuthenticatedUserId, getAuthenticatedAccount, getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { invalidateDepartmentScopedUserIds } from '@/lib/server/department-user-cache';
import logger from '@/lib/logger';
import { CreateTeamLeadInput, CreateAgentInput, Department, UserRole, isValidDepartment } from '@/lib/types';
import { isRoleAllowedInDepartment, RESUME_ONLY_ROLE_ERROR } from '@/lib/utils/user-department-roles';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import { normalizeEmail } from '@/lib/utils/user-hierarchy';
import { getUserBranchIds, normalizeUserBranches } from '@/lib/utils/user-branches';
import { getErrorMessage } from '@/lib/utils';
import { getUsersByIds } from '@/lib/services/user-service';
import { sendLinkedinWithdrawalReport, withdrawLinkedinRequestsForAgent } from '@/lib/server/linkedin-auto-withdraw';
import {
    countRemainingHandoffLeads,
    countRemainingResumeProfiles,
    findCompletedResumeHandoffIds,
    handoffDeactivatedUserProfiles,
    findCompletedUserHandoffIds,
    getPendingLinkedinHandoffIds,
    handoffDeactivatedUserLeads,
    planUserDeactivation,
} from '@/lib/server/user-deactivation';
import { canDeactivateUser, type HandoffUser } from '@/lib/utils/user-deactivation';
import { withLinkedinProfileLock } from '@/lib/server/linkedin-lead-protection';
import { clearCrmIdentityCache } from '@/lib/server/crm-identity-cache';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { canSetUserPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@/lib/utils/password-reset-policy';
import { CRM_IMPERSONATION_COOKIE } from '@/lib/utils/crm-impersonation';
import { appendLeadHistory } from '@/lib/server/lead-history';
import { isProtectedUserFromDeletion } from '@/lib/utils/protected-user';

// Constants
const DATABASE_ID = process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID!;
const USERS_COLLECTION_ID = process.env.NEXT_PUBLIC_APPWRITE_USERS_COLLECTION_ID!;
const AUDIT_LOGS_COLLECTION_ID = "";

type CreateAdminInput = {
    name: string;
    email: string;
    password: string;
};

/** New accounts start with native MFA on. The sign-in gate completes email
 * ownership verification and sends the first code; a failure here only defers
 * enrollment to that gate, which the server requires for every role anyway. */
async function enableNativeMfa(users: { updateMfa: (userId: string, mfa: boolean) => Promise<unknown> }, userId: string) {
    try {
        await users.updateMfa(userId, true);
    } catch (error) {
        logger.warn({ userId, error }, 'Could not enable native MFA for new user; enrollment completes at first sign-in');
    }
}

function getErrorCode(error: unknown): number | undefined {
    return typeof error === 'object' && error !== null && 'code' in error
        ? Number((error as { code: unknown }).code)
        : undefined;
}

function removeDeletedUserReferences(doc: Record<string, unknown>, deletedUserId: string) {
    const updates: Record<string, unknown> = {};
    let changed = false;

    if (doc.teamLeadId === deletedUserId) {
        updates.teamLeadId = null;
        changed = true;
    }

    return changed ? updates : null;
}

function isUnknownAttributeError(error: unknown, attribute: string) {
    const message = getErrorMessage(error);
    return message.includes('Unknown attribute') && message.includes(attribute);
}

async function ensureUserIsActiveAttribute(databases: any) {
    try {
        await databases.getAttribute(DATABASE_ID, USERS_COLLECTION_ID, 'isActive');
        return;
    } catch (error: unknown) {
        const code = getErrorCode(error);
        if (code !== 404) {
            const message = getErrorMessage(error);
            if (!message.includes('Attribute not found') && !message.includes('not found')) {
                throw error;
            }
        }
    }

    try {
        await databases.createBooleanAttribute(
            DATABASE_ID,
            USERS_COLLECTION_ID,
            'isActive',
            false,
            true,
            false
        );
    } catch (error: unknown) {
        const code = getErrorCode(error);
        const message = getErrorMessage(error);
        if (code !== 409 && !message.includes('already exists')) {
            throw error;
        }
    }

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        const attribute = await databases.getAttribute(DATABASE_ID, USERS_COLLECTION_ID, 'isActive');
        const status = typeof attribute === 'object' && attribute !== null && 'status' in attribute
            ? String((attribute as { status: unknown }).status)
            : '';

        if (status === 'available' || status === '') return;
        if (status === 'failed') throw new Error('Failed to create users.isActive attribute');

        await new Promise((resolve) => setTimeout(resolve, 750));
    }

    throw new Error('Timed out waiting for users.isActive attribute to become available');
}

async function filterUpdatesToExistingUserAttributes(
    databases: any,
    updates: Record<string, unknown>
) {
    const entries = await Promise.all(
        Object.entries(updates).map(async ([key, value]) => {
            if (key === 'isActive') {
                await ensureUserIsActiveAttribute(databases);
                return [key, value] as const;
            }

            try {
                await databases.getAttribute(DATABASE_ID, USERS_COLLECTION_ID, key);
                return [key, value] as const;
            } catch (error: unknown) {
                const code = getErrorCode(error);
                const message = getErrorMessage(error);
                if (code === 404 || message.includes('Attribute not found') || message.includes('not found')) {
                    return null;
                }
                throw error;
            }
        })
    );

    return Object.fromEntries(entries.filter((entry): entry is readonly [string, unknown] => Boolean(entry)));
}

async function getCurrentUser() {
  try {
    const { account } = await createSessionClient();
    const user = await account.get();
    return user;
  } catch (error: any) {
    logger.error({ error, message: error?.message, type: error?.type, code: error?.code }, 'getCurrentUser error');
    return null;
  }
}

async function getUserDoc(userId: string) {
    const { databases } = await createAdminClient();
    try {
        const doc = await databases.getDocument(DATABASE_ID, USERS_COLLECTION_ID, userId);
        return doc;
    } catch (error) {
        logger.error({ userId, error }, 'getUserDoc error');
        return null;
    }
}

async function logAuditAction(
    databases: any,
    action: string,
    actorId: string,
    actorName: string,
    targetId: string | undefined,
    targetType: string,
    metadata?: any
) {
    if (!AUDIT_LOGS_COLLECTION_ID) {
        logger.warn('Audit logs collection ID not set, skipping log');
        return;
    }
    try {
        await databases.createDocument(
            DATABASE_ID,
            AUDIT_LOGS_COLLECTION_ID,
            ID.unique(),
            {
                action,
                actorId,
                actorName,
                targetId,
                targetType,
                metadata: metadata ? JSON.stringify(metadata) : null,
                createdAt: new Date().toISOString(),
            },
            [
                Permission.read(Role.any()),
                Permission.update(Role.label('admin')),
                Permission.delete(Role.label('admin')),
            ]
        );
    } catch (error) {
        logger.error({ action, targetId, error }, "Failed to log audit action");
    }
}

export async function createAdminAction(input: CreateAdminInput & { currentUserId: string }) {
    const { currentUserId, name, email, password } = input;

    await assertAuthenticatedUserId(currentUserId);

    const callerDoc = await getUserDoc(currentUserId);
    if (!callerDoc || (callerDoc.role !== 'admin' && callerDoc.role !== 'developer')) {
        throw new Error("Permission denied: Only admins and developers can create admins");
    }

    const { users, databases } = await createAdminClient();
    const userId = ID.unique();
    const normalizedEmail = normalizeEmail(email);

    try {
        await users.create(userId, normalizedEmail, undefined, password, name);
        await enableNativeMfa(users, userId);
    } catch (e: unknown) {
        if (getErrorCode(e) === 409) throw new Error("A user with this email already exists");
        throw e;
    }

    try {
        await databases.createDocument(
            DATABASE_ID,
            USERS_COLLECTION_ID,
            userId,
            {
                name,
                email: normalizedEmail,
                role: 'admin',
                teamLeadId: null,
                isActive: true,
                branchIds: [],
                department: 'sales',
            },
            [
                Permission.read(Role.user(userId)),
                Permission.read(Role.label('admin')),
                Permission.update(Role.user(userId)),
                Permission.update(Role.label('admin')),
                Permission.delete(Role.label('admin')),
            ]
        );

        await logAuditAction(
            databases,
            'USER_CREATE',
            callerDoc.$id,
            callerDoc.name,
            userId,
            'admin',
            { role: 'admin', email: normalizedEmail, name }
        );

        return { success: true, userId };
    } catch (error: unknown) {
        logger.error({ error, userId }, "DB Creation failed, rolling back Auth User");
        await users.delete(userId);
        throw new Error("Failed to create user profile: " + getErrorMessage(error));
    }
}

export async function createDeveloperAction(input: CreateAdminInput & { currentUserId: string }) {
    const { currentUserId, name, email, password } = input;

    await assertAuthenticatedUserId(currentUserId);

    const callerDoc = await getUserDoc(currentUserId);
    if (!callerDoc || (callerDoc.role !== 'admin' && callerDoc.role !== 'developer')) {
        throw new Error("Permission denied: Only admins and developers can create developers");
    }

    const { users, databases } = await createAdminClient();
    const userId = ID.unique();
    const normalizedEmail = normalizeEmail(email);

    try {
        await users.create(userId, normalizedEmail, undefined, password, name);
        await enableNativeMfa(users, userId);
    } catch (e: unknown) {
        if (getErrorCode(e) === 409) throw new Error("A user with this email already exists");
        throw e;
    }

    try {
        await databases.createDocument(
            DATABASE_ID,
            USERS_COLLECTION_ID,
            userId,
            {
                name,
                email: normalizedEmail,
                role: 'developer',
                teamLeadId: null,
                isActive: true,
                branchIds: [],
                department: 'sales',
            },
            [
                Permission.read(Role.user(userId)),
                Permission.read(Role.label('admin')),
                Permission.update(Role.user(userId)),
                Permission.update(Role.label('admin')),
                Permission.delete(Role.label('admin')),
            ]
        );

        await logAuditAction(
            databases,
            'USER_CREATE',
            callerDoc.$id,
            callerDoc.name,
            userId,
            'developer',
            { role: 'developer', email: normalizedEmail, name }
        );

        return { success: true, userId };
    } catch (error: unknown) {
        logger.error({ error, userId }, "DB Creation failed, rolling back Auth User");
        await users.delete(userId);
        throw new Error("Failed to create user profile: " + getErrorMessage(error));
    }
}

export async function createTeamLeadAction(input: CreateTeamLeadInput & { currentUserId: string, role?: 'team_lead' | 'senior_tl' }) {
    const { currentUserId, role = 'team_lead', ...teamLeadInput } = input;

    await assertAuthenticatedUserId(currentUserId);

    const callerDoc = await getUserDoc(currentUserId);
    if (!callerDoc || (callerDoc.role !== 'admin' && callerDoc.role !== 'developer' && callerDoc.role !== 'senior_tl')) {
        throw new Error("Permission denied: Only admins, developers, and senior TLs can create team leads");
    }

    const { name, email, password, branchIds, primaryBranchId, department } = teamLeadInput;
    if (callerDoc.role === 'senior_tl' && (department !== callerDoc.department || role !== 'team_lead')) {
        throw new Error('Senior TLs can only create Team Leads in their own department.');
    }
    if (!isRoleAllowedInDepartment(role, department ?? 'sales')) {
        throw new Error(RESUME_ONLY_ROLE_ERROR);
    }
    const reportingSeniorId = role === 'team_lead' && department === 'resume'
        && callerDoc.role === 'senior_tl' && callerDoc.department === 'resume' ? callerDoc.$id : null;
    const branchMembership = normalizeUserBranches(branchIds, primaryBranchId);
    const { users, databases } = await createAdminClient();
    const userId = ID.unique();

    try {
        await users.create(userId, email, undefined, password, name);
        await enableNativeMfa(users, userId);
    } catch (e: any) {
        if (e.code === 409) throw new Error("A user with this email already exists");
        throw e;
    }

    try {
        await databases.createDocument(
            DATABASE_ID,
            USERS_COLLECTION_ID,
            userId,
            {
                name,
                email,
                role: role,
                teamLeadId: reportingSeniorId,
                isActive: true,
                ...branchMembership,
                ...(department ? { department } : {}),
            },
            [
                 Permission.read(Role.user(userId)),
                 // Permission.read(Role.users()), // Removed global read access for security
                 Permission.update(Role.user(userId)),
            ]
        );

        // Log audit
        await logAuditAction(
            databases,
            'USER_CREATE',
            callerDoc.$id,
            callerDoc.name,
            userId,
            role,
            { role, email, name, ...branchMembership, department: department ?? 'sales' }
        );

        invalidateDepartmentScopedUserIds();

        return { success: true };
    } catch (error: any) {
        logger.error({ error, userId }, "DB Creation failed, rolling back Auth User");
        await users.delete(userId);
        throw new Error("Failed to create user profile: " + error.message);
    }
}

export async function createAgentAction(input: CreateAgentInput & { currentUserId: string }) {
    const { currentUserId, ...agentInput } = input;

    await assertAuthenticatedUserId(currentUserId);

    const callerDoc = await getUserDoc(currentUserId);
    if (!callerDoc || (callerDoc.role !== 'team_lead' && callerDoc.role !== 'senior_tl' && callerDoc.role !== 'admin' && callerDoc.role !== 'developer')) {
        throw new Error("Permission denied: Only team leads, senior TLs, admins, or developers can create agents");
    }

    if (callerDoc.role !== 'admin' && callerDoc.role !== 'developer') {
        const callerBranches = (callerDoc.branchIds as string[]) || [];
        for (const bid of agentInput.branchIds) {
            if (!callerBranches.includes(bid)) {
                throw new Error(`Branch ${bid} is not in your assigned branches`);
            }
        }
    }

    const role: UserRole = agentInput.role ?? 'agent';
    if (role !== 'agent' && role !== 'lead_generation' && role !== 'monitor' && role !== 'operations' && role !== 'compliance' && role !== 'resume_admin') {
        throw new Error('Invalid role for createAgentAction');
    }
    if (role === 'resume_admin' && !['admin', 'developer'].includes(callerDoc.role)) throw new Error('Permission denied');
    if (role === 'compliance' && callerDoc.role !== 'admin') throw new Error('Permission denied');
    if ((role === 'monitor' || role === 'operations') && callerDoc.role !== 'admin' && callerDoc.role !== 'developer') {
        throw new Error('Permission denied: Only admins and developers can create this role');
    }

    const { name, email, password, branchIds, primaryBranchId, department } = agentInput;
    if (callerDoc.role === 'senior_tl' && callerDoc.department === 'resume' && department !== 'resume') {
        throw new Error('A Resume Senior TL can only create Resume users.');
    }
    if (!isRoleAllowedInDepartment(role, department ?? 'sales')) {
        throw new Error(RESUME_ONLY_ROLE_ERROR);
    }
    const branchMembership = normalizeUserBranches(branchIds, primaryBranchId);
    const { users, databases } = await createAdminClient();
    const userId = ID.unique();

    const isJustTeamLead = callerDoc.role === 'team_lead';
    let teamLeadId = role === 'resume_admin' || role === 'monitor' || role === 'operations' || role === 'compliance' ? null : (isJustTeamLead ? callerDoc.$id : (agentInput.teamLeadId || null));
    if (callerDoc.role === 'senior_tl' && callerDoc.department === 'resume' && department === 'resume') {
        const { documents } = await databases.listDocuments(DATABASE_ID, USERS_COLLECTION_ID, [
            Query.equal('department', 'resume'), Query.equal('role', 'team_lead'),
            Query.equal('teamLeadId', callerDoc.$id), Query.equal('isActive', true),
            ...(teamLeadId ? [Query.equal('$id', teamLeadId)] : []), Query.limit(2),
        ]);
        if (documents.length !== 1) throw new Error('Select an active Team Lead who reports to you.');
        teamLeadId = documents[0].$id;
    }
    if (!teamLeadId && role !== 'monitor' && role !== 'operations' && role !== 'compliance' && callerDoc.role !== 'admin' && callerDoc.role !== 'developer' && callerDoc.role !== 'senior_tl') {
        throw new Error("Agents must be assigned to a Team Lead");
    }

    try {
        await users.create(userId, email, undefined, password, name);
        await enableNativeMfa(users, userId);
    } catch (e: any) {
        if (e.code === 409) throw new Error("A user with this email already exists");
        throw e;
    }

    try {
        const permissions = [
            Permission.read(Role.user(userId)),
            // Permission.read(Role.users()), // Removed global read access for security
            ...(teamLeadId ? [Permission.read(Role.user(teamLeadId))] : []),
            Permission.update(Role.user(userId)),
            ...(teamLeadId ? [Permission.update(Role.user(teamLeadId))] : []),
        ];

        await databases.createDocument(
            DATABASE_ID,
            USERS_COLLECTION_ID,
            userId,
            {
                name,
                email,
                role,
                teamLeadId,
                isActive: true,
                ...branchMembership,
                ...(department ? { department } : {}),
            },
            permissions
        );

        // Log audit
        await logAuditAction(
            databases,
            'USER_CREATE',
            callerDoc.$id,
            callerDoc.name,
            userId,
            role,
            { role, email, name, ...branchMembership, teamLeadId, department: department ?? 'sales' }
        );

        invalidateDepartmentScopedUserIds();

        return { success: true };
    } catch (error: any) {
        logger.error({ error, userId }, "DB Creation failed, rolling back Auth User");
        await users.delete(userId);
        throw new Error("Failed to create user profile: " + error.message);
    }
}

export async function updateUserAction(input: {
    userId: string;
    name?: string;
    role?: UserRole;
    teamLeadId?: string | null;
    branchIds?: string[];
    primaryBranchId?: string | null;
    email?: string;
    department?: Department;
    currentUserId: string;
}) {
    const { userId, name, role, teamLeadId, branchIds, primaryBranchId, email, department, currentUserId } = input;

    await assertAuthenticatedUserId(currentUserId);

    const callerDoc = await getUserDoc(currentUserId);
    if (!callerDoc) throw new Error("User profile not found");

    const targetUserDoc = await getUserDoc(userId);
    if (!targetUserDoc) throw new Error("Target user not found");

    if (callerDoc.role !== 'admin' && (role === 'compliance' || targetUserDoc.role === 'compliance')) {
        throw new Error('Permission denied');
    }
    const isCallerAdmin = callerDoc.role === 'admin' || callerDoc.role === 'developer';
    const isCallerTeamLead = callerDoc.role === 'team_lead' || callerDoc.role === 'senior_tl';

    // Permission Check
    if (!isCallerAdmin && !isCallerTeamLead) {
        throw new Error("Permission denied");
    }

    if (callerDoc.role === 'team_lead' && targetUserDoc.teamLeadId !== currentUserId) {
        throw new Error("Permission denied: You can only update agents on your team");
    }

    if (callerDoc.role === 'senior_tl' && targetUserDoc.department !== callerDoc.department) {
        throw new Error("Permission denied: You can only update users in your department");
    }

    // Senior TL and Compliance are Resume-only. Checked only when the role or
    // department changes so legacy records can still have other fields edited.
    const roleChanges = role !== undefined && role !== targetUserDoc.role;
    const currentDepartment: Department = targetUserDoc.department === 'resume' ? 'resume' : 'sales';
    const departmentChanges = department !== undefined && department !== currentDepartment;
    if (roleChanges || departmentChanges) {
        const finalRole = roleChanges ? role : targetUserDoc.role;
        const finalDepartment = departmentChanges ? department : currentDepartment;
        if (!isRoleAllowedInDepartment(finalRole, finalDepartment)) {
            throw new Error(RESUME_ONLY_ROLE_ERROR);
        }
    }

    const { users, databases } = await createAdminClient();

    try {
        const updates: any = {};
        let newAuthEmail: string | null = null;
        if (name !== undefined) {
            if (!isCallerAdmin) throw new Error('Only admins or developers can update names.');
            const trimmedName = name.trim();
            if (!trimmedName || trimmedName.length > 255) throw new Error('Enter a valid name.');
            updates.name = trimmedName;
            await users.updateName(userId, trimmedName);
        }

        if (email && email !== targetUserDoc.email) {
            if (!isCallerAdmin) {
                throw new Error("Only admins or developers can update email addresses.");
            }

            const normalizedNewEmail = normalizeEmail(email);
            const existingAuth = await users.list([
                Query.equal('email', normalizedNewEmail)
            ]);

            if (existingAuth.total > 0 && existingAuth.users[0].$id !== userId) {
                throw new Error("A user with this email already exists");
            }

            updates.email = normalizedNewEmail;
            newAuthEmail = normalizedNewEmail;
        }

        if (role && role !== targetUserDoc.role) {
             if (!isCallerAdmin) {
                 throw new Error("Only admins or developers can change user roles.");
             }
             updates.role = role;
             if (role === 'admin' || role === 'developer') {
                 updates.teamLeadId = null;
             }
        }

        if (teamLeadId !== undefined && teamLeadId !== targetUserDoc.teamLeadId) {
             if (!isCallerAdmin && callerDoc.role !== 'senior_tl') {
                 throw new Error("Team Leads cannot reassign Team Leads.");
             }
             if (teamLeadId && (role ?? targetUserDoc.role) === 'team_lead' && (department ?? currentDepartment) === 'resume') {
                 const senior = teamLeadId === userId ? null : await getUserDoc(teamLeadId);
                 if (!senior || senior.department !== 'resume' || senior.role !== 'senior_tl' || senior.isActive === false) {
                     throw new Error('Choose an active Resume Senior TL.');
                 }
             }
             updates.teamLeadId = teamLeadId;
        }

        if (branchIds !== undefined || primaryBranchId !== undefined) {
             const finalBranchIds = branchIds ?? getUserBranchIds({ branchIds: targetUserDoc.branchIds || [], branchId: targetUserDoc.branchId || null });
             const retainedPrimary = finalBranchIds.includes(targetUserDoc.primaryBranchId) ? targetUserDoc.primaryBranchId : null;
             const membership = normalizeUserBranches(finalBranchIds,
               primaryBranchId !== undefined ? primaryBranchId : retainedPrimary);
             // Validate branches if not Admin
             if (!isCallerAdmin) {
                 const callerBranches = (callerDoc.branchIds as string[]) || [];
                 // Managers/TLs can only assign branches they have access to
                 for (const bid of membership.branchIds) {
                     if (!callerBranches.includes(bid)) {
                         throw new Error(`Branch ${bid} is not in your assigned branches`);
                     }
                 }
             }
             Object.assign(updates, membership);
        }

        if (department !== undefined && department !== targetUserDoc.department) {
            if (!isCallerAdmin) {
                throw new Error("Only admins or developers can change a user's department.");
            }
            if (!isValidDepartment(department)) {
                throw new Error("Invalid department");
            }
            updates.department = department;
        }

        if (Object.keys(updates).length === 0) return { success: true };

        // Update auth user if email changed
        if (newAuthEmail) {
            await users.updateEmail(userId, newAuthEmail);
        }

        let permissions: string[] | undefined;

        if (updates.teamLeadId !== undefined || updates.role) {
            const finalTeamLeadId = updates.teamLeadId !== undefined ? updates.teamLeadId : targetUserDoc.teamLeadId;

            permissions = [
                Permission.read(Role.user(userId)),
                // Permission.read(Role.users()), // Removed global read access for security
                Permission.update(Role.user(userId))
            ];

            if (finalTeamLeadId) {
                permissions!.push(Permission.read(Role.user(finalTeamLeadId)));
                permissions!.push(Permission.update(Role.user(finalTeamLeadId)));
            }
        }

        await databases.updateDocument(
            DATABASE_ID,
            USERS_COLLECTION_ID,
            userId,
            updates,
            permissions // Pass new permissions if calculated
        );

        // Log audit
        await logAuditAction(
           databases,
           'USER_UPDATE',
           callerDoc.$id,
           callerDoc.name,
           userId,
           'user',
           updates
        );

        // Department/role/active changes affect the cached department-scoped
        // user-id set used by lead visibility filters. Drop it so the next
        // listLeadsAction / listLeadCountsAction sees the new set.
        invalidateDepartmentScopedUserIds();

        return { success: true };

    } catch (error: any) {
        logger.error({ error, userId }, "Update user failed");
        const errorMessage = error?.message || String(error);
        throw new Error("Failed to update user: " + errorMessage);
    }
}

export async function deleteUserAction(input: {
    userId: string;
    currentUserId: string;
}) {
    const { userId, currentUserId } = input;

    await assertAuthenticatedUserId(currentUserId);

    if (userId === currentUserId) {
        throw new Error("Admins cannot delete their own account from user management");
    }

    const callerDoc = await getUserDoc(currentUserId);
    if (!callerDoc || (callerDoc.role !== 'admin' && callerDoc.role !== 'developer')) {
        throw new Error("Permission denied: Only admins and developers can delete users");
    }

    const { users, databases } = await createAdminClient();
    const targetUserDoc = await databases.uncachedReads.getDocument(DATABASE_ID, USERS_COLLECTION_ID, userId).catch(error => {
        if (getErrorCode(error) === 404) return null;
        throw error;
    });
    if (!targetUserDoc) throw new Error("Target user not found");

    const protectedUserError = 'This CRM account is protected from deletion.';
    if (targetUserDoc.role === 'compliance' && callerDoc.role !== 'admin') throw new Error('Permission denied');
    if (isProtectedUserFromDeletion(targetUserDoc)) throw new Error(protectedUserError);

    // Check the sign-in email too in case the CRM profile and Appwrite account differ.
    const targetAccount = await users.get(userId).catch(error => {
        if (getErrorCode(error) === 404) return null;
        throw error;
    });
    if (targetAccount && isProtectedUserFromDeletion(targetAccount)) throw new Error(protectedUserError);

    try {
        const relatedUsers = await databases.listDocuments(
            DATABASE_ID,
            USERS_COLLECTION_ID,
            [Query.limit(5000)]
        );

        // Bound the cascade: Appwrite's write rate limit will reject a
        // 5000-wide Promise.all. Process the related users with a small
        // concurrency pool so we don't trip the rate limit while still
        // finishing in roughly 5000/CONCURRENCY waves.
        const CONCURRENCY = 10;
        const queue = relatedUsers.documents
            .filter((doc: Record<string, unknown>) => doc.$id !== userId)
            .map((doc: Record<string, unknown>) => async () => {
                const updates = removeDeletedUserReferences(doc, userId);
                if (!updates) return;
                try {
                    await databases.updateDocument(
                        DATABASE_ID,
                        USERS_COLLECTION_ID,
                        String(doc.$id),
                        updates
                    );
                } catch (e) {
                    logger.error({ error: e, deletedUserId: userId, docId: doc.$id }, `Failed to update user after delete`);
                }
            });

        // Simple in-house pool: process queue CONCURRENCY at a time.
        const workers = Array.from({ length: CONCURRENCY }, async () => {
            while (queue.length) {
                const job = queue.shift();
                if (!job) return;
                await job();
            }
        });
        await Promise.all(workers);

        await databases.deleteDocument(DATABASE_ID, USERS_COLLECTION_ID, userId);
        await users.delete(userId);

        await logAuditAction(
            databases,
            'USER_DELETE',
            callerDoc.$id,
            callerDoc.name,
            userId,
            'user',
            { role: targetUserDoc.role, email: targetUserDoc.email, name: targetUserDoc.name }
        );

        // Drop the cached department-scoped user-id set — the deleted user
        // may have been included.
        invalidateDepartmentScopedUserIds();

        return { success: true };
    } catch (error: unknown) {
        logger.error({ error, userId }, "Delete user failed");
        const errorMessage = getErrorMessage(error);
        throw new Error("Failed to delete user: " + errorMessage);
    }
}

export async function previewUserDeactivationAction(input: { userId: string; currentUserId: string; recipientId?: string }) {
    await assertAuthenticatedUserId(input.currentUserId);
    const { databases } = await createAdminClient();
    const plan = await planUserDeactivation(databases, input.currentUserId, input.userId, input.recipientId);
    return { hash: plan.hash, recipientId: plan.recipient?.$id || '',
        recipients: plan.recipients.map(({ $id, name, role }) => ({ $id, name, role })),
        openLeads: plan.leads.filter(lead => !lead.isClosed).length,
        closedLeads: plan.leads.filter(lead => lead.isClosed).length,
        requests: plan.requests.length, accounts: plan.accounts.length, resumeProfiles: plan.profiles.length };
}

export async function getCompletedUserHandoffsAction(userIds: string[]): Promise<string[]> {
    const actor = await getAuthenticatedUserDoc();
    if (!Array.isArray(userIds) || userIds.length > 50 || userIds.some(id => typeof id !== 'string' || !id || id.length > 36)) {
        throw new Error('Invalid users for handoff status.');
    }
    if (!userIds.length) return [];

    const { databases } = await createAdminClient();
    const { documents } = await databases.uncachedReads.listDocuments(DATABASE_ID, COLLECTIONS.USERS, [
        Query.equal('$id', userIds), Query.equal('isActive', false), Query.limit(userIds.length),
    ]);
    const targets = (documents as unknown as HandoffUser[]).filter(target => canDeactivateUser(actor, target));
    const [sales, resume] = await Promise.all([
        findCompletedUserHandoffIds(databases, targets.filter(target => target.department !== 'resume').map(target => target.$id)),
        findCompletedResumeHandoffIds(databases, targets.filter(target => target.department === 'resume').map(target => target.$id)),
    ]);
    return [...sales, ...resume];
}

export async function setAgentActiveAction(input: {
    userId: string;
    isActive: boolean;
    currentUserId: string;
    recipientId?: string;
    planHash?: string;
}) {
    const { userId, isActive, currentUserId } = input;

    await assertAuthenticatedUserId(currentUserId);

    const { users, databases } = await createAdminClient();
    databases.clearReadCacheForCollection(COLLECTIONS.USERS);
    const callerDoc = await getUserDoc(currentUserId);
    if (!callerDoc) throw new Error("Caller not found");

    const isTL = callerDoc.role === 'team_lead' || callerDoc.role === 'senior_tl';
    const isAdminOrDev = callerDoc.role === 'admin' || callerDoc.role === 'developer';

    if (!isAdminOrDev && !isTL) {
        throw new Error("Permission denied: Only admins, developers, team leads, and senior TLs can update agent active status");
    }

    const targetUserDoc = await getUserDoc(userId);
    if (!targetUserDoc) throw new Error("Target user not found");

    if (callerDoc.role === 'team_lead' && targetUserDoc.teamLeadId !== currentUserId) {
        throw new Error("Permission denied: You can only update the active status of agents on your team");
    }

    if (callerDoc.role === 'senior_tl' && (targetUserDoc.department || 'sales') !== (callerDoc.department || 'sales')) {
        throw new Error("Permission denied: You can only update users in your department");
    }

    if (targetUserDoc.role !== 'agent' && targetUserDoc.role !== 'lead_generation' && targetUserDoc.role !== 'monitor' && targetUserDoc.role !== 'operations') {
        throw new Error("Only agents, lead generation users, monitors, and operations can be inactivated from this action");
    }
    if (!canDeactivateUser(callerDoc as unknown as HandoffUser, targetUserDoc as unknown as HandoffUser)) {
        throw new Error('Permission denied: You cannot update this user.');
    }

    return withLinkedinProfileLock(databases, `crm:user-deactivation:${userId}`, userId, async () => {
        const plan = !isActive ? await planUserDeactivation(databases, currentUserId, userId, input.recipientId) : null;
        if (plan && (!input.planHash || plan.hash !== input.planHash)) {
            throw new Error('The handoff preview changed. Review a fresh preview before inactivating.');
        }
        let leadsTransferred = 0;
        let profilesTransferred = 0;
        let remainingProfiles = 0;
        let linkedinWithdrawn = 0;
        let withdrawalErrors = 0;
        let reportEmailSent = false;
        let reportRecipientCount = 0;

        try {
            await users.updateStatus(userId, isActive);
            // Stop reusing this instance's validated sessions; others expire within seconds.
            if (!isActive) clearCrmIdentityCache();

            const updates = isActive
                ? { isActive: true }
                : {
                    isActive: false,
                };

            const schemaSafeUpdates = await filterUpdatesToExistingUserAttributes(databases, updates);

            try {
                await databases.updateDocument(
                    DATABASE_ID,
                    USERS_COLLECTION_ID,
                    userId,
                    schemaSafeUpdates
                );
            } catch (error: unknown) {
                if (!isUnknownAttributeError(error, 'isActive')) {
                    throw error;
                }

                await ensureUserIsActiveAttribute(databases);
                await databases.updateDocument(
                    DATABASE_ID,
                    USERS_COLLECTION_ID,
                    userId,
                    schemaSafeUpdates
                );
            }

            let remainingLeads = 0;
            if (plan) {
                // Login is disabled first. Failures leave a visible, retryable handoff
                // instead of reporting a successful deactivation with stranded leads.
                try {
                    if (plan.resume) {
                        profilesTransferred = await handoffDeactivatedUserProfiles(databases, plan, 10);
                        remainingProfiles = await countRemainingResumeProfiles(databases, userId);
                        revalidatePath('/resume');
                        revalidatePath('/resume-marketing');
                    } else {
                        for (const accountDoc of plan.accounts) {
                            if (accountDoc.isActive === false) continue;
                            await databases.updateDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_ACCOUNTS,
                                accountDoc.$id, { isActive: false });
                        }
                        const now = new Date();
                        databases.clearReadCacheForCollection(COLLECTIONS.LINKEDIN_REQUESTS);
                        const result = await withdrawLinkedinRequestsForAgent(databases,
                            { $id: targetUserDoc.$id, name: String(targetUserDoc.name ?? userId) }, now,
                            plan.accounts.map(account => account.$id));
                        linkedinWithdrawn = result.withdrawn.length;
                        withdrawalErrors = result.errors.length;
                        if (withdrawalErrors) throw new Error(`${withdrawalErrors} LinkedIn withdrawals failed.`);
                        // Keep each request short. The dialog continues with fresh previews
                        // of the remaining records under the same confirmed recipient.
                        leadsTransferred = await handoffDeactivatedUserLeads(plan, 10);
                        try {
                            const report = await sendLinkedinWithdrawalReport(databases, result.withdrawn, now);
                            reportEmailSent = report.emailSent;
                            reportRecipientCount = report.recipientCount;
                        } catch (error) { logger.error({ error, userId }, 'Withdrawal report delivery failed'); }

                        remainingLeads = await countRemainingHandoffLeads(databases, userId);
                        if (remainingLeads === 0 && (await getPendingLinkedinHandoffIds(databases, [userId])).has(userId)) {
                            throw new Error('LinkedIn accounts or requests still need to be processed.');
                        }
                    }
                } catch (error) {
                    throw new Error(`Login is disabled. Handoff is incomplete: ${getErrorMessage(error)} Use Complete handoff on the inactive user to retry.`);
                }
            }

            await logAuditAction(
                databases,
                'USER_UPDATE',
                callerDoc.$id,
                callerDoc.name,
                userId,
                targetUserDoc.role,
                { isActive, recipientId: plan?.recipient?.$id, leadsTransferred, profilesTransferred, linkedinWithdrawn }
            );

            // Inactivating a user affects which leads they're visible for.
            invalidateDepartmentScopedUserIds();
            databases.clearReadCacheForCollection(COLLECTIONS.LEADS);

            return { success: true, leadsTransferred, remainingLeads, profilesTransferred, remainingProfiles, linkedinWithdrawn, withdrawalErrors, reportEmailSent, reportRecipientCount };
        } catch (error: unknown) {
            invalidateDepartmentScopedUserIds();
            console.error("Agent active status update failed", error);
            throw new Error("Failed to update agent active status: " + getErrorMessage(error));
        }
    });
}

export async function getUsersNamesAction(ids: string[]): Promise<Record<string, string>> {
    try {
        await getAuthenticatedAccount();
        const usersMap = await getUsersByIds(ids);
        const result: Record<string, string> = {};
        for (const [id, user] of Array.from(usersMap.entries())) {
            result[id] = user.name;
        }
        return result;
    } catch (error) {
        console.error("Failed to fetch user names:", error);
        return {};
    }
}

/**
 * Set another user's password directly. Admins may do this for agents and team
 * leads; the CRM owner for everyone. Every session of the target is ended, and
 * the change (never the password) is recorded in history.
 */
export async function setUserPasswordAction(input: { userId: string; password: string }) {
    const userId = typeof input?.userId === 'string' ? input.userId : '';
    const password = typeof input?.password === 'string' ? input.password : '';
    if (!userId || userId.length > 36) throw new Error('Choose a user.');
    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        throw new Error(`Password must be ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters.`);
    }
    if ((await cookies()).get(CRM_IMPERSONATION_COOKIE)?.value) {
        throw new Error('Stop impersonating before changing a password.');
    }
    const [account, actor] = await Promise.all([getAuthenticatedAccount(), getAuthenticatedUserDoc()]);
    if (actor.$id !== account.$id) throw new Error('Unauthorized');

    const { users, databases } = await createAdminClient();
    databases.clearReadCacheForCollection?.(COLLECTIONS.USERS);
    const target = await getUserDoc(userId);
    if (!target) throw new Error('User not found.');
    // The owner check uses the native sign-in email as well as the CRM profile.
    const actorForPolicy = { $id: actor.$id, role: actor.role, isActive: actor.isActive,
        email: account.email?.trim().toLowerCase() === actor.email?.trim().toLowerCase() ? actor.email : '' };
    if (!canSetUserPassword(actorForPolicy, { $id: target.$id, role: target.role, email: target.email })) {
        throw new Error("Permission denied: You cannot change this user's password.");
    }

    await users.updatePassword(userId, password);
    // Old sessions must not outlive a password an admin replaced.
    await users.deleteSessions(userId).catch(error => logger.warn({ userId, error }, 'Password set but sessions could not be ended'));
    clearCrmIdentityCache();
    await appendLeadHistory(databases, { eventType: 'USER_PASSWORD_SET', actor: { id: actor.$id, name: actor.name },
        payload: { targetUserId: target.$id, targetName: target.name, targetRole: target.role } })
        .catch(error => logger.warn({ userId, error }, 'Password set but history could not be recorded'));
    return { success: true };
}
