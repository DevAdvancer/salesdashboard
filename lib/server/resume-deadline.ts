import { createHmac, timingSafeEqual } from 'node:crypto';
import { RESUME_STAGE_SLA_MS } from '@/lib/constants/resume-sla';
import { RESUME_PROFILE_STAGES, type ResumeProfileStage } from '@/lib/types';

export const SLA_TOPIC = 'resume-stage-deadlines';
export type Deadline = { profileId: string; stage: ResumeProfileStage; startedAt: string; due: number };
export type SignedDeadline = Deadline & { signature: string };

function sign(job: Deadline) {
  const key = process.env.CRON_SECRET;
  if (!key) throw new Error('Missing SLA signing configuration.');
  return createHmac('sha256', key)
    .update(JSON.stringify([SLA_TOPIC, job.profileId, job.stage, job.startedAt, job.due]))
    .digest('base64url');
}

export function validDeadline(job: SignedDeadline) {
  if (!job || typeof job.profileId !== 'string' || typeof job.startedAt !== 'string'
    || !RESUME_PROFILE_STAGES.includes(job.stage) || typeof job.signature !== 'string'
    || !Number.isSafeInteger(job.due)) return false;
  const duration = RESUME_STAGE_SLA_MS[job.stage];
  if (duration === undefined || job.due !== Date.parse(job.startedAt) + duration) return false;
  const actual = Buffer.from(job.signature);
  const expected = Buffer.from(sign(job));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Publish before committing the stage. A failed save leaves a harmless job whose
// stage timestamp cannot match. A queue outage must not leave a silently untracked SLA.
export async function scheduleResumeDeadline(profileId: string, stage: ResumeProfileStage, startedAt: string) {
  const duration = RESUME_STAGE_SLA_MS[stage];
  if (duration === undefined || process.env.VERCEL_ENV !== 'production') return;
  const due = Date.parse(startedAt) + duration;
  const job = { profileId, stage, startedAt, due };
  const signature = sign(job);
  const { send } = await import('@vercel/queue');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await send(SLA_TOPIC, { ...job, signature }, {
        idempotencyKey: signature,
        delaySeconds: Math.max(0, Math.ceil((due - Date.now()) / 1000)),
        retentionSeconds: 3 * 86400,
      });
      return;
    } catch {
      if (attempt === 2) throw new Error('Could not schedule the SLA. The stage was not saved. Please retry.');
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}
