export function getNotificationUrl(
  targetId?: string | null,
  targetType?: string | null,
  notificationType?: string | null,
  department?: string
): string | null {
  if (!targetId || !targetType) return null;
  const type = targetType.toLowerCase();
  
  if (type === 'lead') {
    if (notificationType && notificationType.toUpperCase().includes('PAYMENT')) {
      return '/client/' + targetId;
    }
    return '/leads/' + targetId;
  }
  if (type === 'client') return '/client/' + targetId;
  if (type === 'resume_profile') return '/resume/' + targetId;
  if (type === 'call_request') return department === 'resume' ? '/call-requests' : '/my-call-requests';
  if (type === 'interview') return '/resume/' + targetId;
  if (type === 'mock') return '/resume/' + targetId;
  if (type === 'user') return '/profile/' + targetId;
  if (type === 'linkedin_requests') return '/linkedin-requests';
  return null;
}
