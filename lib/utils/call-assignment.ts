import type { CallRequest, User } from '@/lib/types';

type Actor = Pick<User, '$id' | 'role' | 'department'>;

export function canCreateResumeProfile(actor: Actor) {
  return canAssignResumeProfiles(actor) || (actor.department === 'resume' && actor.role === 'agent');
}

export function canAssignCalls(actor: Actor) {
  return ['admin', 'developer', 'monitor', 'operations'].includes(actor.role)
    || (actor.department === 'resume' && (actor.role === 'senior_tl' || actor.role === 'team_lead'));
}

// Resume Admins manage profiles, but call assignment belongs to the TLs.
export function canAssignResumeProfiles(actor: Actor) {
  return canAssignCalls(actor) || (actor.department === 'resume' && actor.role === 'resume_admin');
}

export function canHandleCall(actor: Actor, _request: Pick<CallRequest, 'assignedToId'>) {
  return canAssignResumeProfiles(actor) || (actor.department === 'resume' && actor.role === 'agent');
}

export function canReceiveCall(actor: Actor, target: Pick<User, 'role' | 'department' | 'isActive'>) {
  if (!canAssignCalls(actor) || target.department !== 'resume' || target.isActive === false) return false;
  return target.role === 'agent' || target.role === 'team_lead'
    || (target.role === 'senior_tl' && actor.role !== 'team_lead');
}
