'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/lib/contexts/auth-context';
import { ProtectedRoute } from '@/components/protected-route';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import { Branch, User } from '@/lib/types';
import { User as UserIcon } from 'lucide-react';
import { listBranches } from '@/lib/services/branch-service';
import { client, databases } from '@/lib/appwrite';
import { useIsVisible } from '@/lib/hooks/use-is-visible';
import { getAllActiveUsers, getUsersByBranches } from '@/lib/services/user-service';
import {
  TreeNode,
  formatBranches,
  sortUsersForHierarchy,
} from '@/components/hierarchy/hierarchy-tree';

export default function ResumeHierarchyPage() {
  return (
    <ProtectedRoute componentKey="resume-hierarchy">
      <ResumeHierarchyContent />
    </ProtectedRoute>
  );
}

function ResumeHierarchyContent() {
  const { user, isAdmin, isMonitor } = useAuth();
  // The resume page is only reachable for Resume-team members and the
  // leadership roles. Both groups should see the full Resume tree.
  const canReadAllHierarchy = isAdmin || isMonitor;
  const isResumeSenior = user?.role === 'senior_tl' && user.department === 'resume';
  const isVisible = useIsVisible();
  const [users, setUsers] = useState<User[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const reloadTimeoutRef = useRef<number | null>(null);

  const loadData = useCallback(async () => {
    if (!user) return;

    try {
      setIsLoading(true);
      let allUsers: User[] = [];

      if (canReadAllHierarchy || isResumeSenior) {
        // Only Resume users are ever shown or used to pick branches below.
        allUsers = await getAllActiveUsers(5000, 'resume');
      } else {
        allUsers = await getUsersByBranches(user.branchIds || [], 5000);
      }

      if (isResumeSenior && !canReadAllHierarchy) {
        const leadIds = new Set(allUsers.filter(member => member.department === 'resume'
          && member.role === 'team_lead' && member.teamLeadId === user.$id).map(member => member.$id));
        allUsers = allUsers.filter(member => member.$id === user.$id
          || member.teamLeadId === user.$id || leadIds.has(member.teamLeadId ?? ''));
      }

      const branchList = await listBranches();
      // Build a per-user department map once, then use it to filter the
      // branch list. A branch is only shown on the Resume page if at
      // least one Resume-department user is assigned to it. Branches
      // whose only assignees are Sales-team members are filtered out so
      // the page never cross-contaminates the two teams.
      const userDeptById = new Map<string, string>();
      for (const raw of allUsers) {
        const id = String(raw.$id ?? '');
        if (!id) continue;
        const dept = String(raw.department ?? 'sales');
        userDeptById.set(id, dept);
      }
      setBranches(
        branchList.filter((branch) => {
          if (!canReadAllHierarchy && !isResumeSenior) {
            if (!(user.branchIds || []).includes(branch.$id)) return false;
          }
          const assignedUserIds = allUsers.flatMap((u) => {
            const branchIds = Array.isArray(u.branchIds) ? u.branchIds : [];
            return branchIds.includes(branch.$id)
              ? [String(u.$id ?? '')]
              : [];
          });
          return assignedUserIds.some(
            (uid) => userDeptById.get(uid) === 'resume',
          );
        }),
      );

      // Hard split: only users on the Resume team are rendered. A
      // user with a missing or 'sales' department is never shown on
      // this page, even if they were returned by the query above.
      const resumeOnly = allUsers.filter(
        (mapped) =>
          mapped.isActive !== false &&
          mapped.department === 'resume',
      );
      setUsers(resumeOnly);
    } catch (error) {
      console.error('Error loading resume hierarchy:', error);
    } finally {
      setIsLoading(false);
    }
  }, [user, canReadAllHierarchy, isResumeSenior]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!user || !isVisible) return;

    const databaseId = process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID!;
    const collectionId = process.env.NEXT_PUBLIC_APPWRITE_USERS_COLLECTION_ID!;

    const unsubscribe = client.subscribe(
      `databases.${databaseId}.collections.${collectionId}.documents`,
      () => {
        if (reloadTimeoutRef.current !== null) {
          window.clearTimeout(reloadTimeoutRef.current);
        }
        reloadTimeoutRef.current = window.setTimeout(() => {
          try {
            databases.clearReadCacheForCollection(collectionId);
          } catch {}
          void loadData();
        }, 250);
      },
    );

    return () => {
      if (reloadTimeoutRef.current !== null) {
        window.clearTimeout(reloadTimeoutRef.current);
      }
      unsubscribe();
    };
  }, [user, loadData, isVisible]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  const seniorIds = new Set(users.filter(user => user.role === 'senior_tl').map(user => user.$id));
  const leadIds = new Set(users.filter(user => user.role === 'team_lead').map(user => user.$id));
  const rootUsers = sortUsersForHierarchy(users.filter(user =>
    user.role === 'senior_tl' || (user.role === 'team_lead' && !seniorIds.has(user.teamLeadId ?? '')),
  ));
  const unassignedUsers = sortUsersForHierarchy(users.filter(user =>
    (user.role === 'agent' || user.role === 'lead_generation') &&
    !seniorIds.has(user.teamLeadId ?? '') && !leadIds.has(user.teamLeadId ?? ''),
  ));
  const branchMap = new Map(
    branches.map((branch) => [branch.$id, branch.name]),
  );

  return (
    <div className="container mx-auto space-y-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">
          Resume Team Hierarchy
        </h1>
        <p className="text-muted-foreground">
          Agents report to Team Leads, and Team Leads report to Senior TLs.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Team Structure</CardTitle>
          <CardDescription>
            {canReadAllHierarchy
              ? 'Senior TLs, Team Leads, and their teams'
              : 'Your team structure'}
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <div className="min-w-[500px] p-4">
            {rootUsers.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                No Resume hierarchy data found.
              </div>
            ) : (
              <div className="space-y-8">
                {rootUsers.map((root) => (
                  <div
                    key={root.$id}
                    className="border-l-2 border-primary/20 pl-4">
                    <TreeNode
                      user={root}
                      allUsers={users}
                      branchMap={branchMap}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {unassignedUsers.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Resume Users Not Under Anyone</CardTitle>
            <CardDescription>
              Resume agents and lead generation users without a lead in this view.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {unassignedUsers.map((agent) => (
                <div
                  key={agent.$id}
                  className="flex items-start gap-3 p-3 rounded-lg border bg-card text-card-foreground shadow-sm">
                  <div className="p-2 rounded-full bg-yellow-100 text-yellow-600 dark:bg-yellow-900/20">
                    <UserIcon className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="font-medium text-sm">{agent.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {agent.email}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {formatBranches(agent, branchMap)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
