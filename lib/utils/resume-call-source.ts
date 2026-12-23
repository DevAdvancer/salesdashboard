export const RESUME_ADMIN_CALL_PREFIX = 'resume-admin:';

export function resumeCallSource(leadId?: string | null) {
  return leadId?.startsWith(RESUME_ADMIN_CALL_PREFIX) ? 'resume_admin' : 'sales';
}

export function parseResumeCallChat(raw?: string | null) {
  try {
    const rows: unknown = JSON.parse(raw || '[]');
    return Array.isArray(rows) ? rows as import('@/lib/types').CallRequestChatMessage[] : [];
  } catch {
    return [];
  }
}
