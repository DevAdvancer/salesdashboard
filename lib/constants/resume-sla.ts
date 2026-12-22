import { RESUME_PROFILE_STAGES, type ResumeProfileStage } from '@/lib/types';

const HOUR = 60 * 60 * 1000;
export const RESUME_STAGE_SLA_MS: Partial<Record<ResumeProfileStage, number>> = {
  'Tenure making': 2 * HOUR,
  Approval: HOUR,
  Formatting: 3 * HOUR,
  Sent: HOUR,
  'Modification/Approval': 24 * HOUR,
};

export const MARKETING_READY_STAGE: ResumeProfileStage = 'Modification/Approval';

// Interpret old labels without changing stored timestamps or compliance decisions.
const aliases: Partial<Record<ResumeProfileStage, string[]>> = {
  'Tenure making': ['Draft', 'Draft & Approval', '1. Draft & Approval', '1. Draft'],
  'Modification/Approval': ['Modification /Approval (candidate/client)', '3. Modification /Approval (candidate/client)', 'Modification / Approval (candidate/client)'],
  Sent: ['2. Sent'],
};

export function storedStageNames(stage: ResumeProfileStage) {
  return [stage, ...(aliases[stage] ?? [])];
}

export function resumeStageName(value: string) {
  const label = (value || '').replace(/^\d+\.\s*/, '').trim();
  if (label.startsWith('Doc Missing')) return 'Doc Missing';
  return RESUME_PROFILE_STAGES.find(stage => stage === label || aliases[stage]?.includes(label)) ?? label;
}

export function canSelectResumeStage(currentStage: string, nextStage: ResumeProfileStage, approved: boolean) {
  return approved || nextStage === 'Stalled'
    || (resumeStageName(currentStage) === 'Stalled' && nextStage === 'Tenure making');
}

export function stageSlaLabel(value: string) {
  const label = resumeStageName(value);
  const stage = RESUME_PROFILE_STAGES.find(name => name === label);
  if (!stage) return label === 'Doc Missing' ? 'Paused' : 'No SLA';
  const duration = RESUME_STAGE_SLA_MS[stage];
  if (duration === undefined) return 'No SLA';
  const hours = duration / HOUR;
  return hours + (hours === 1 ? ' hour' : ' hours');
}
