'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, Check, ExternalLink } from 'lucide-react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAccess } from '@/lib/contexts/access-control-context';
import { useAuth } from '@/lib/contexts/auth-context';
import { listNotifications, markNotificationRead } from '@/lib/services/sop-service';
import { client, COLLECTIONS, DATABASE_ID } from '@/lib/appwrite';
import type { NotificationRecord } from '@/lib/types';
import { getLatestNotifications } from '@/lib/utils/notifications';
import { useToast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';
import { showBrowserNotification, playNotificationSound, primeNotificationPermission } from '@/lib/utils/notification-sound';
import { useIsVisible } from '@/lib/hooks/use-is-visible';
import { getNotificationUrl } from '@/lib/utils/notification-link';

const NOTIFICATION_FALLBACK_POLL_MS = 15 * 60 * 1000;
const NOTIFICATION_FORCE_REFRESH_COOLDOWN_MS = 5000;

function formatNotificationTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toLocaleDateString("en-US", { timeZone: "America/New_York", 
    month: 'short',
    day: 'numeric',
  });
}

export function NotificationBell({ className }: { className?: string }) {
  const router = useRouter();
  const { user } = useAuth();
  const { canAccess, isLoading: accessLoading } = useAccess();
  const { toast } = useToast();
  const isVisible = useIsVisible();
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const toastedIdsRef = useRef<Set<string>>(new Set());
  // First load seeds the "already seen" set without popping — otherwise every
  // pre-existing unread notification would fire a browser popup + sound at once
  // on mount. Only notifications that arrive after this initial load pop.
  const hasSeededRef = useRef(false);
  const lastForceRefreshAt = useRef(0);
  const lastLoadedAt = useRef(0);

  const canSeeNotifications = Boolean(user) && !accessLoading && canAccess('notifications');
  const unreadCount = useMemo(
    () => notifications.filter((notification) => !notification.readAt).length,
    [notifications]
  );
  const visibleNotifications = useMemo(
    () => getLatestNotifications(notifications, 5),
    [notifications]
  );

  // Dedupe concurrent loads by reusing an in-flight promise.
  const loadPromiseRef = useRef<Promise<void> | null>(null);

  const load = useCallback(async ({ forceRefresh = false }: { forceRefresh?: boolean } = {}) => {
    if (!user || !canSeeNotifications) return;
    // Share an in-flight request if one is already running.
    if (loadPromiseRef.current) {
      try {
        await loadPromiseRef.current;
      } catch {}
      return;
    }

    const run = async () => {
      try {
        setLoading(true);
        const next = await listNotifications(user.$id, { forceRefresh });
        setNotifications(next);
        lastLoadedAt.current = Date.now();

        // On the very first load, mark every current notification as already
        // seen so we don't retroactively pop popups for a backlog of unread
        // items. Subsequent loads pop only genuinely new arrivals.
        if (!hasSeededRef.current) {
          next.forEach((notification) => toastedIdsRef.current.add(notification.$id));
          hasSeededRef.current = true;
        }

        const visibleToasts = next.filter(
          (notification) =>
            !notification.readAt &&
            !toastedIdsRef.current.has(notification.$id)
        );

        visibleToasts.forEach((notification) => {
          toastedIdsRef.current.add(notification.$id);
          // Play sound and show browser notification
          playNotificationSound();
          showBrowserNotification(notification.title || 'Notification', {
            body: notification.body,
            icon: '/favicon.ico',
            tag: notification.$id,
          });
          // Also show in-app toast
          toast({
            title: notification.title || 'Notification',
            description: notification.body,
          });
        });
      } catch (error) {
        console.error('Failed to load notification bell:', error);
        setNotifications([]);
      } finally {
        setLoading(false);
        loadPromiseRef.current = null;
      }
    };

    loadPromiseRef.current = run();
    await loadPromiseRef.current;
  }, [canSeeNotifications, toast, user]);

  const forceLoad = useCallback(() => {
    const now = Date.now();
    if (now - lastForceRefreshAt.current < NOTIFICATION_FORCE_REFRESH_COOLDOWN_MS) {
      return;
    }

    lastForceRefreshAt.current = now;
    void load({ forceRefresh: true });
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canSeeNotifications) return;

    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      const shouldForceRefresh =
        Date.now() - lastLoadedAt.current >= NOTIFICATION_FALLBACK_POLL_MS;
      void load({ forceRefresh: shouldForceRefresh });
    }, NOTIFICATION_FALLBACK_POLL_MS);
    // No focus reload: the change stream re-checks as soon as the tab becomes
    // visible again, and only a real change for this user forces a reload.

    return () => {
      window.clearInterval(intervalId);
    };
  }, [canSeeNotifications, load]);

  useEffect(() => {
    if (!user || !canSeeNotifications || !isVisible) return;

    const unsubscribe = client.subscribe(
      `databases.${DATABASE_ID}.collections.${COLLECTIONS.NOTIFICATIONS}.documents`,
      (response: any) => {
        // Only force a reload if the notification is actually for this user
        if (response.payload && response.payload.recipientId === user.$id) {
          forceLoad();
        }
      }
    );

    return () => {
      unsubscribe();
    };
  }, [canSeeNotifications, load, user, isVisible]);

  if (!canSeeNotifications) {
    return null;
  }

  const markRead = async (notificationId: string) => {
    if (!user) return;
    try {
      const updated = await markNotificationRead(user.$id, notificationId);
      setNotifications((current) =>
        current.map((notification) =>
          notification.$id === notificationId
            ? { ...notification, readAt: updated?.readAt ?? new Date().toISOString() }
            : notification
        )
      );
    } catch (error) {
      console.error('Failed to mark notification read:', error);
    }
  };

  return (
    <div className={cn('relative z-50 w-10', className)}>
      <button
        type="button"
        aria-label="Notifications"
        aria-expanded={open}
        title="Notifications"
        onClick={() => {
          // Bell click is a genuine user gesture — use it to prime the OS
          // notification permission so later popups can actually fire.
          primeNotificationPermission();
          setOpen((value) => !value);
          void load();
        }}
        className="relative flex size-10 items-center justify-center rounded-full border border-border bg-[var(--soft-cloud)] text-foreground shadow-none transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ink)]"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex min-w-5 items-center justify-center rounded-full bg-foreground px-1.5 text-[0.6875rem] font-semibold text-background">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute left-0 top-12 w-[min(22rem,calc(100vw-2rem))] border border-border bg-background shadow-none">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div>
              <p className="text-sm font-semibold">Notifications</p>
              <p className="text-xs text-muted-foreground">{unreadCount} unread</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                router.push('/notifications');
              }}
            >
              <ExternalLink className="mr-2 h-3.5 w-3.5" />
              Open
            </Button>
          </div>

          <div className="max-h-[22rem] overflow-y-auto p-2">
            {loading ? (
              <div className="space-y-2 p-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : visibleNotifications.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">No notifications yet.</p>
            ) : (
              visibleNotifications.map((notification) => {
                const url = getNotificationUrl(notification.targetId, notification.targetType, notification.type, user?.department);
                const content = (
                  <div className="min-w-0">
                    <p className={cn("truncate text-sm font-medium", url && "text-primary group-hover:underline")}>
                      {notification.title}
                    </p>
                    <p className="line-clamp-2 text-xs text-muted-foreground">{notification.body}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {notification.type} / {formatNotificationTime(notification.createdAt)}
                    </p>
                  </div>
                );

                return (
                  <div key={notification.$id} className="px-3 py-2 hover:bg-muted/50 group">
                    <div className="flex items-start justify-between gap-3">
                      {url ? (
                        <Link href={url} className="flex-1" onClick={() => setOpen(false)}>
                          {content}
                        </Link>
                      ) : (
                        <div className="flex-1">
                          {content}
                        </div>
                      )}
                      {!notification.readAt && (
                        <button
                          type="button"
                          aria-label="Mark notification read"
                          title="Mark read"
                          onClick={() => markRead(notification.$id)}
                          className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
