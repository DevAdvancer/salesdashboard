"use client";

import { useEffect } from "react";
import { focusManager, keepPreviousData, useQuery } from "@tanstack/react-query";
import { buildScope, queryKeys } from "@/lib/queries/keys";
import type { LeadListFilters, UserRole } from "@/lib/types";
import { wantsFreshLeadRead } from "@/lib/queries/leads/use-lead-change-refresh";

const FOCUS_COOLDOWN_MS = 10_000;

export interface UseLeadsQueryArgs {
  userId: string;
  role: UserRole;
  branchIds?: string[];
  filters: LeadListFilters;
  page: number;
  pageSize: number;
}

/**
 * Server-paginated leads list. The query key embeds (scope, filters,
 * page, pageSize) so any of those changing triggers a refetch.
 *
 * `placeholderData: keepPreviousData` holds the previous page's rows
 * visible while the next page loads, so the table doesn't flash empty
 * during pagination.
 *
 * For UI that needs the full set (e.g. dashboard insights), use the
 * `forExport: true` path via {@link useLeadsForExportQuery} instead.
 */
export function useLeadsQuery({
  userId,
  role,
  branchIds,
  filters,
  page,
  pageSize,
}: UseLeadsQueryArgs) {
  const scope = buildScope(userId, role);
  const activeList = filters.isClosed === false;
  const clientHistory = filters.isClosed === true && filters.sortBy === 'closedAt';

  const query = useQuery({
    queryKey: queryKeys.leads.list(
      scope,
      { ...filters, branchIds },
      page,
      pageSize
    ),
    queryFn: async ({ signal }) => {
      const response = await fetch('/api/leads/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filters,
          userId,
          role,
          branchIds,
          options: { page, pageSize, ...(wantsFreshLeadRead() ? { fresh: true } : {}) }
        }),
        signal
      });

      if (!response.ok) {
        let errorMessage = "Failed to fetch leads";
        try {
          const errorData = await response.json();
          if (errorData.error) errorMessage = errorData.error;
        } catch (e) {
          // ignore parsing error if it's not JSON
        }
        throw new Error(errorMessage);
      }

      return response.json();
    },
    enabled: Boolean(userId),
    // A closure can happen while the list is unmounted and change signals are missed.
    ...(activeList || clientHistory ? {
      staleTime: activeList ? 0 : 30_000,
      refetchOnMount: 'always' as const,
      refetchOnWindowFocus: !activeList,
    } : {}),
    ...(activeList ? { refetchOnReconnect: true } : {}),
    placeholderData: keepPreviousData,
  });

  // Coalesce rapid tab returns into one trailing read. A successful refresh
  // from a change signal supersedes it. Mount, reconnect and search stay immediate.
  const { dataUpdatedAt, refetch, isError } = query;
  useEffect(() => {
    if (!activeList || !userId) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => void refetch({ cancelRefetch: false });
    const unsubscribe = focusManager.subscribe(focused => {
      clearTimeout(pending);
      if (!focused) return;
      const remaining = dataUpdatedAt + FOCUS_COOLDOWN_MS - Date.now();
      if (isError || remaining <= 0) refresh();
      else pending = setTimeout(refresh, remaining);
    });
    return () => {
      clearTimeout(pending);
      unsubscribe();
    };
  }, [activeList, userId, dataUpdatedAt, isError, refetch]);
  return query;
}
