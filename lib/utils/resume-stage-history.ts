import { parseResumeData } from '@/lib/utils/resume-fields';

export const RESUME_STAGE_REASON_LIMIT = 500;

export interface ResumeStageEvent {
  id: string;
  type: 'changed' | 'stall_requested' | 'stall_approved' | 'stall_rejected';
  from: string;
  to: string;
  reason: string;
  actorId: string;
  actorName: string;
  at: string;
  requestId?: string;
}

export function resumeStageHistory(raw?: string | null): ResumeStageEvent[] {
  const history = parseResumeData(raw).stageHistory;
  if (!Array.isArray(history)) return [];
  return history.filter((entry): entry is ResumeStageEvent => entry && typeof entry === 'object'
    && ['changed', 'stall_requested', 'stall_approved', 'stall_rejected'].includes(entry.type)
    && ['id', 'from', 'to', 'reason', 'actorId', 'actorName', 'at'].every(key => typeof entry[key] === 'string'));
}

export function pendingStallRequest(history: ResumeStageEvent[]) {
  const last = history.at(-1);
  return last?.type === 'stall_requested' ? last : null;
}
