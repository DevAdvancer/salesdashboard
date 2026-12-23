import {
  createLeadNoteAction,
  listLeadNotesAction,
  refreshNotificationsAction,
  clearAllNotificationsAction,
  markNotificationReadAction,
  updateLeadFollowUpAction,
} from '@/app/actions/sop';
import { cacheClientRead, clearClientReadCache } from '@/lib/utils/client-read-cache';
import type {
  Lead,
  LeadNote,
  LeadNoteVisibility,
  NotificationRecord,
} from '@/lib/types';

export interface UpdateLeadFollowUpInput {
  actorId: string;
  leadId: string;
  nextFollowUpAt?: string | null;
  nextAction?: string | null;
  lastContactedAt?: string | null;
  followUpStatus?: string | null;
}

export function updateLeadFollowUp(input: UpdateLeadFollowUpInput): Promise<Lead> {
  return updateLeadFollowUpAction(input).then((lead) => {
    clearClientReadCache('reports:weekly');
    return lead;
  }).finally(() => clearClientReadCache('sop:'));
}

export function listLeadNotes(actorId: string, leadId: string): Promise<LeadNote[]> {
  return listLeadNotesAction(actorId, leadId);
}

export function createLeadNote(input: {
  actorId: string;
  leadId: string;
  body: string;
  visibility: LeadNoteVisibility;
}): Promise<LeadNote> {
  return createLeadNoteAction(input);
}



export function listNotifications(
  actorId: string,
  options: { forceRefresh?: boolean } = {}
): Promise<NotificationRecord[]> {
  return cacheClientRead('sop:listNotifications', [actorId], () =>
    readNotifications(actorId),
    { forceRefresh: options.forceRefresh }
  );
}

// The last list the server sent, reused when it reports that nothing changed.
let lastNotifications: { actorId: string; marker: string; rows: NotificationRecord[] } | null = null;

async function readNotifications(actorId: string): Promise<NotificationRecord[]> {
  const known = lastNotifications?.actorId === actorId ? lastNotifications : null;
  const { marker, notifications } = await refreshNotificationsAction(actorId, known?.marker);
  if (!notifications) return known?.rows ?? [];
  lastNotifications = marker ? { actorId, marker, rows: notifications } : null;
  return notifications;
}

export function markNotificationRead(
  actorId: string,
  notificationId: string
): Promise<NotificationRecord> {
  return markNotificationReadAction(actorId, notificationId).finally(() => clearClientReadCache('sop:listNotifications'));
}

export function clearAllNotifications(actorId: string): Promise<{ deletedCount: number }> {
  return clearAllNotificationsAction(actorId).finally(() => clearClientReadCache('sop:listNotifications'));
}
