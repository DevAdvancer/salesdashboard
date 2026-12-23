import { logger } from '@/lib/utils/logger';
import { ID, Permission, Role, Query } from 'appwrite';
import { account, DATABASE_ID, invalidateCollectionReads } from '@/lib/appwrite';
import { referenceDatabases as databases } from '@/lib/services/reference-databases';
import { logAction } from '@/lib/services/audit-service';
import { invalidateAuditLogReferenceCache } from '@/lib/services/audit-log-reference-service';
import { User, UserRole, Department, CreateAgentInput, CreateTeamLeadInput } from '@/lib/types';
import { cached, clearCache } from '@/lib/utils/resource-cache';
import { normalizeUserBranches } from '@/lib/utils/user-branches';
async function updateUserAction(input: Parameters<typeof import('@/app/actions/user').updateUserAction>[0]) {
  const result = await (await import('@/app/actions/user')).updateUserAction(input);
  invalidateUsersCache();
  return result;
}

const USERS_COLLECTION_ID = process.env.NEXT_PUBLIC_APPWRITE_USERS_COLLECTION_ID!;

function normalizeDepartment(value: unknown): Department {
  return value === 'resume' ? 'resume' : 'sales';
}

function matchesDepartmentScope(user: User, departmentScope?: Department | 'all'): boolean {
  if (!departmentScope || departmentScope === 'all') {
    return true;
  }

  return normalizeDepartment(user.department) === departmentScope;
}

export function isUserVisible(user: User, includeInactive = false): boolean {
  if (!includeInactive && !user.isActive) return false;
  if (user.email.toLowerCase() === 'unassigned@silverspaceinc.com') return false;
  return true;
}

/**
 * Map an Appwrite document to a User object
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapDocToUser(doc: any): User {
  return {
    $id: doc.$id,
    name: doc.name as string,
    email: doc.email as string,
    role: doc.role as UserRole,
    department: ((doc.department as Department) ?? 'sales') as Department,
    teamLeadId: (doc.teamLeadId as string) || null,
    branchIds: Array.isArray(doc.branchIds) ? doc.branchIds : [],
    primaryBranchId: typeof doc.primaryBranchId === 'string' ? doc.primaryBranchId : null,
    isActive: doc.isActive !== false,
    branchId: (doc.branchId as string) || null,
    $createdAt: doc.$createdAt,
    $updatedAt: doc.$updatedAt,
  };
}


/**
 * Get users by branch ID.
 * Returns all users whose branchIds array contains the given branchId.
 */
export async function getUsersByBranch(branchId: string): Promise<User[]> {
  try {
    const response = await databases.listDocuments(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      [
        Query.or([
          Query.contains('branchIds', [branchId]),
          Query.equal('branchId', branchId)
        ])
      ]
    );
    return response.documents.map(mapDocToUser).filter(u => isUserVisible(u));
  } catch (error: unknown) {
    logger.error('Error fetching users by branch:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch users by branch');
  }
}

/**
 * Get all users whose branchIds overlap with the given array
 */
export async function getUsersByBranches(branchIds: string[], limit?: number): Promise<User[]> {
  if (!branchIds.length) return [];
  try {
    const response = await databases.listDocuments(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      [
        Query.or([
          Query.contains('branchIds', branchIds),
          // For legacy users, we use a string attribute `branchId`.
          // We can't do Query.equal('branchId', branchIds) since equal expects a single string.
          // However, we can map them and construct a larger Query.or. But Appwrite supports
          // Query.equal('attr', [array]) to match any of the array values!
          Query.equal('branchId', branchIds)
        ]),
        ...(limit === undefined ? [] : [Query.limit(limit)]),
      ]
    );
    return response.documents.map(mapDocToUser).filter(u => isUserVisible(u));
  } catch (error: unknown) {
    logger.error('Error fetching users by branches:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch users by branches');
  }
}

export async function getAllActiveUsers(limit = 5000, department?: 'sales' | 'resume'): Promise<User[]> {
  return cached(`users:all-active:${limit}${department ? `:${department}` : ''}`, 5 * 60 * 1000, async () => {
    try {
      const response = await databases.listDocuments(
        DATABASE_ID,
        USERS_COLLECTION_ID,
        [
          Query.select([
            '$id',
            'name',
            'email',
            'role',
            'teamLeadId',
            'branchIds',
            'primaryBranchId',
            'isActive',
            'department',
          ]),
          ...(department ? [Query.equal('department', department)] : []),
          Query.limit(limit),
        ]
      );
      return response.documents.map(mapDocToUser).filter((user) => isUserVisible(user));
    } catch (error: unknown) {
      logger.error('Error fetching all active users:', error);
      throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch all active users');
    }
  });
}

/**
 * Get users assignable to a lead based on the creator's role and branches.
 * - Admin/Developer/Monitor/Operations: all active users across all branches
 * - Team Lead: agents with overlapping branchIds (excluding self)
 * - Agent: empty array
 */
export async function getAssignableUsers(
  creatorRole: UserRole,
  creatorBranchIds: string[],
  creatorId?: string,
  departmentScope?: Department | 'all',
  includeInactive: boolean = false
): Promise<User[]> {
  // Build a stable cache key from the args that change the result.
  // branchIds is normalized (sorted) so [{a,b}] and [{b,a}] hit the same entry.
  const cacheKey =
    `users:assignable:${creatorRole}:` +
    (creatorBranchIds || []).slice().sort().join(',') +
    ':' +
    (creatorId || '') +
    ':' +
    (departmentScope || 'all') +
    ':' +
    (includeInactive ? 'all' : 'active');

  return cached(cacheKey, 5 * 60 * 1000, async () => {
    if (creatorRole === 'agent' || creatorRole === 'lead_generation') return [];

    // Operations is a read-only leadership role that mirrors admin/dev
    // visibility (no branch scoping). The shared branchIds guard below
    // was previously short-circuiting operations users to an empty list
    // when their branchIds were unset, which made the "Assigned To"
    // filter on the leads page and the dashboard insights render as
    // empty for operations.
    if (
      creatorRole !== 'admin' &&
      creatorRole !== 'developer' &&
      creatorRole !== 'monitor' &&
      creatorRole !== 'operations' &&
      creatorRole !== 'senior_tl' &&
      !creatorBranchIds.length
    ) {
      return [];
    }

    try {
      const allowedRoles: UserRole[] =
        creatorRole === 'admin' || creatorRole === 'developer'
          ? ['admin', 'developer', 'team_lead', 'senior_tl', 'agent', 'operations', 'monitor']
          : creatorRole === 'senior_tl'
            ? ['team_lead', 'senior_tl', 'agent']
            : creatorRole === 'team_lead'
              ? ['agent']
              : creatorRole === 'monitor' || creatorRole === 'operations'
                ? ['admin', 'developer', 'team_lead', 'senior_tl', 'agent', 'operations', 'monitor']
                : [];

      if (!allowedRoles.length) return [];

      const queries = [
        allowedRoles.length === 1
          ? Query.equal('role', allowedRoles[0])
          : Query.equal('role', allowedRoles)
      ];

      // Only team_lead scopes by branchIds; admin/developer/monitor/operations/senior_tl
      // see across all branches by design.
      if (creatorRole !== 'admin' && creatorRole !== 'developer' && creatorRole !== 'monitor' && creatorRole !== 'operations' && creatorRole !== 'senior_tl') {
        if (creatorBranchIds.length) {
          queries.push(
            Query.or([
              Query.contains('branchIds', creatorBranchIds),
              Query.equal('branchId', creatorBranchIds)
            ])
          );
        }
      }

      if (creatorRole === 'team_lead' && creatorId) {
        queries.push(Query.equal('teamLeadId', creatorId));
      }

      const response = await databases.listDocuments(
        DATABASE_ID,
        USERS_COLLECTION_ID,
        [
          // Project only the fields the UI consumes. Skips prefs, avatar URL,
          // timestamps, etc. which would otherwise ship with every user.
          Query.select([
            '$id',
            'name',
            'email',
            'role',
            'teamLeadId',
            'branchIds',
            'primaryBranchId',
            'isActive',
            'department',
          ]),
          ...queries,
          // Cap to 5,000 users — well above any real team size, and the
          // Appwrite default page size is 25, which silently truncates
          // large user lists (e.g. >25 agents+TLs) and causes the dashboard
          // KPI to render an incomplete roster.
          Query.limit(5000),
        ]
      );

      const users = response.documents
        .map(mapDocToUser)
        .filter((u) => isUserVisible(u, includeInactive))
        .filter((u) => matchesDepartmentScope(u, departmentScope));
      return creatorId ? users.filter(u => u.$id !== creatorId) : users;
    } catch (error: unknown) {
      logger.error('Error fetching assignable users:', error);
      throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch assignable users');
    }
  });
}

/**
 * Get all agents for a specific team lead
 */
export async function getAgentsByTeamLead(
  teamLeadId: string,
  departmentScope?: Department | 'all',
  includeInactive: boolean = false,
): Promise<User[]> {
  return cached(`users:agents:${teamLeadId}:${departmentScope || 'all'}:${includeInactive}`, 5 * 60 * 1000, async () => {
    try {
      const response = await databases.listDocuments(
        DATABASE_ID,
        USERS_COLLECTION_ID,
        [
          Query.select([
            '$id',
            'name',
            'email',
            'role',
            'teamLeadId',
            'branchIds',
            'primaryBranchId',
            'isActive',
            'department',
          ]),
          Query.equal('teamLeadId', teamLeadId),
          Query.or([Query.equal('role', 'agent'), Query.equal('role', 'lead_generation')]),
          // Cap to 5,000 users — Appwrite's default page size is 25, which
          // silently truncates large teams in the dashboard KPI roster.
          Query.limit(5000),
        ]
      );
      return response.documents
        .map(mapDocToUser)
        .filter((user) => matchesDepartmentScope(user, departmentScope))
        .filter((user) => isUserVisible(user, includeInactive));
    } catch (error: unknown) {
      logger.error('Error fetching agents by team lead:', error);
      throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch agents by team lead');
    }
  });
}

/**
 * Invalidate every cached user-related entry. Call this from user
 * create/update/delete flows so the change shows up immediately.
 *
 * This now performs surgical invalidation on the underlying
 * appwrite-read-cache (so only `users` collection reads are dropped),
 * while still clearing the resource-cache prefixes that other services
 * (assignable users, agents-by-team-lead, etc.) rely on.
 */
export function invalidateUsersCache(): void {
  clearCache('users:');
  invalidateCollectionReads(USERS_COLLECTION_ID);
  invalidateAuditLogReferenceCache();
}

/**
 * Get a user by ID
 */
export async function getUserById(userId: string): Promise<User> {
  // Validate ID format before calling Appwrite
  // Appwrite ID rules: max 36 chars, a-z, A-Z, 0-9, period, hyphen, underscore. Can't start with special char.
  const validIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/;

  if (!userId || !validIdPattern.test(userId)) {
    logger.warn(`[getUserById] Skipped invalid ID: "${userId}"`);
    throw new Error(`Invalid ID format: ${userId}`);
  }

  try {
    const userDoc = await databases.getDocument(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      userId
    );
    return mapDocToUser(userDoc);
  } catch (error: unknown) {
    const err = error as Record<string, unknown>;
    const code = typeof err?.code === 'number' ? err.code : null;
    const message = typeof err?.message === 'string' ? (error instanceof Error ? error.message : String(error)) : String(error);

    if (code === 404 || message.toLowerCase().includes('could not be found') || message.toLowerCase().includes('not found')) {
      throw new Error(`User not found: ${userId}`);
    }

    logger.error('Error fetching user:', error);
    throw new Error(message || 'Failed to fetch user');
  }
}

export async function getUserByIdOrNull(userId: string): Promise<User | null> {
  const validIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/;

  if (!userId || !validIdPattern.test(userId)) {
    return null;
  }

  try {
    const userDoc = await databases.getDocument(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      userId
    );
    return mapDocToUser(userDoc);
  } catch (error: unknown) {
    const err = error as Record<string, unknown>;
    const code = typeof err?.code === 'number' ? err.code : null;
    const message = typeof err?.message === 'string' ? (error instanceof Error ? error.message : String(error)) : String(error);
    const normalizedMessage = message.toLowerCase();

    if (code === 404 || normalizedMessage.includes('could not be found') || normalizedMessage.includes('not found')) {
      return null;
    }
    throw error;
  }
}

/**
 * Bulk-fetch users by ID. Replaces N individual getDocument calls with a
 * single listDocuments using Query.equal('$id', ids).
 *
 * Appwrite's Query.equal supports an array of values for indexed attributes.
 * For a large id set, fall back to chunked parallel calls (chunkSize 100 is
 * the documented array cap for Query.equal).
 */
export async function getUsersByIds(ids: string[]): Promise<Map<string, User>> {
  const result = new Map<string, User>();
  if (!ids || ids.length === 0) return result;

  const validIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/;
  const validIds = Array.from(new Set(ids.filter((id) => id && validIdPattern.test(id))));
  if (validIds.length === 0) return result;

  const CHUNK_SIZE = 100;
  const chunks: string[][] = [];
  for (let i = 0; i < validIds.length; i += CHUNK_SIZE) {
    chunks.push(validIds.slice(i, i + CHUNK_SIZE));
  }

  const responses = await Promise.all(
    chunks.map((chunk) =>
      databases
        .listDocuments(DATABASE_ID, USERS_COLLECTION_ID, [
          Query.select([
            '$id',
            'name',
            'email',
            'role',
            'teamLeadId',
            'branchIds',
            'primaryBranchId',
            'isActive',
            'department',
          ]),
          Query.equal('$id', chunk),
          Query.limit(chunk.length),
        ])
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .catch(() => ({ documents: [] as any[] }))
    )
  );

  for (const response of responses) {
    for (const doc of response.documents) {
      result.set(doc.$id, mapDocToUser(doc));
    }
  }

  return result;
}

/**
 * Get user by email address
 */
export async function getUserByEmail(email: string): Promise<User | null> {
  try {
    const response = await databases.listDocuments(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      [Query.equal('email', email)]
    );

    if (response.documents.length === 0) {
      return null;
    }

    return mapDocToUser(response.documents[0]);
  } catch (error: unknown) {
    logger.error('Error fetching user by email:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch user by email');
  }
}

/**
 * Get all agents in the system
 */
export async function getAllAgents(): Promise<User[]> {
  try {
    const response = await databases.listDocuments(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      [Query.equal('role', 'agent')]
    );
    return response.documents.map(mapDocToUser).filter(u => isUserVisible(u));
  } catch (error: unknown) {
    logger.error('Error fetching all agents:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch all agents');
  }
}

/**
 * Update a user's information
 */
export async function updateUser(
  userId: string,
  data: Partial<Pick<User, 'name' | 'email'>>
): Promise<User> {
  try {
    await updateUserAction({ userId, ...data, currentUserId: (await account.get()).$id });
    invalidateCollectionReads(USERS_COLLECTION_ID);
    return getUserById(userId);
  } catch (error: unknown) {
    logger.error('Error updating user:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to update user');
  }
}

/**
 * Update a user's assigned team lead
 */
export async function updateUserTeamLead(
  agentId: string,
  teamLeadId: string | null
): Promise<User> {
  try {
    await updateUserAction({ userId: agentId, teamLeadId, currentUserId: (await account.get()).$id });
    invalidateCollectionReads(USERS_COLLECTION_ID);
    return getUserById(agentId);
  } catch (error: unknown) {
    logger.error('Error updating user team lead:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to update user team lead');
  }
}

/**
 * Remove a user from a branch (clears the branchId).
 */
export async function removeUserFromBranch(
  userId: string,
  branchId: string
): Promise<User> {
  try {
    const user = await getUserById(userId);
    if (!user) {
      throw new Error('User not found');
    }
    if (user.branchIds && user.branchIds.length > 0) {
      const updatedBranchIds = user.branchIds.filter((id) => id !== branchId);
      const membership = normalizeUserBranches(updatedBranchIds,
        updatedBranchIds.includes(user.primaryBranchId || '') ? user.primaryBranchId : null);
      await updateUserAction({ userId, ...membership, currentUserId: (await account.get()).$id });
      invalidateCollectionReads(USERS_COLLECTION_ID);
      return getUserById(userId);
    }
    if (user.branchId === branchId) {
      await updateUserAction({ userId, branchIds: [], primaryBranchId: null, currentUserId: (await account.get()).$id });
      invalidateCollectionReads(USERS_COLLECTION_ID);
      return getUserById(userId);
    }
    return user;
  } catch (error: unknown) {
    logger.error('Error removing user from branch:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to remove user from branch');
  }
}

/**
 * Update a user's role
 */
export async function updateUserRole(
  userId: string,
  role: UserRole
): Promise<User> {
  try {
    await updateUserAction({ userId, role, currentUserId: (await account.get()).$id });
    invalidateCollectionReads(USERS_COLLECTION_ID);
    return getUserById(userId);
  } catch (error: unknown) {
    logger.error('Error updating user role:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to update user role');
  }
}

/**
 * Get all subordinates for a user (recursive)
 * This includes:
 * 1. Users who have a teamLeadId that reports to this user
 * 2. Recursive: agents of team leads
 */
export async function getSubordinates(userId: string): Promise<User[]> {
  try {
    const directReportsResponse = await databases.listDocuments(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      [
        Query.equal('teamLeadId', userId)
      ]
    );
    const directReports = directReportsResponse.documents.map(mapDocToUser);

    // Combine (no recursion needed since agents report directly to a team lead)
    const uniqueSubordinates = Array.from(new Map(directReports.map(item => [item.$id, item])).values());

    return uniqueSubordinates;
  } catch (error: unknown) {
    logger.error('Error fetching subordinates:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch subordinates');
  }
}

/**
 * Get all team leads (optionally filtered by branchIds)
 */
export async function getTeamLeads(
  branchIds?: string[],
  departmentScope?: Department | 'all',
  includeInactive: boolean = false,
): Promise<User[]> {
  try {
    const queries = [Query.equal('role', ['team_lead', 'senior_tl'])];

    if (branchIds && branchIds.length > 0) {
      queries.push(
        Query.or([
          Query.contains('branchIds', branchIds),
          Query.equal('branchId', branchIds)
        ])
      );
    }

    const response = await databases.listDocuments(
      DATABASE_ID,
      USERS_COLLECTION_ID,
      queries
    );
    return response.documents
      .map(mapDocToUser)
      .filter((user) => matchesDepartmentScope(user, departmentScope))
      .filter((user) => isUserVisible(user, includeInactive));
  } catch (error: unknown) {
    logger.error('Error fetching team leads:', error);
    throw new Error((error instanceof Error ? error.message : String(error)) || 'Failed to fetch team leads');
  }
}

/**
 * Get CC emails for a support request from the current user.
 * Returns the emails of the user's team lead and any other supervisors in the chain.
 */
export async function getSupportRequestCcEmails(currentUser: User): Promise<string[]> {
  try {
    const ccEmails = new Set<string>();

    // Walk up the chain to find supervisors (team leads, admins)
    let currentId: string | null = currentUser.teamLeadId;
    const visited = new Set<string>([currentUser.$id]);

    for (let depth = 0; depth < 5 && currentId; depth++) {
      if (visited.has(currentId)) break;
      visited.add(currentId);
      try {
        const supervisor = await getUserById(currentId);
        if (supervisor?.email) {
          ccEmails.add(supervisor.email);
        }
        currentId = supervisor?.teamLeadId || null;
      } catch {
        break;
      }
    }

    return Array.from(ccEmails);
  } catch (error: unknown) {
    logger.error('Error fetching support request CC emails:', error);
    return [];
  }
}
