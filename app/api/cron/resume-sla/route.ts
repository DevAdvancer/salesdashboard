import { handleCallback } from '@vercel/queue';
import { SLA_TOPIC, validDeadline, type SignedDeadline } from '@/lib/server/resume-deadline';
import { deliverResumeDeadline } from '@/lib/services/resume-sla-service';

export const runtime = 'nodejs';
export const maxDuration = 60;

// No public cron scan. Only signed, delayed messages may reach the database.
export const POST = handleCallback<SignedDeadline>(async (job, metadata) => {
  if (process.env.VERCEL_ENV !== 'production' || metadata.topicName !== SLA_TOPIC || !validDeadline(job)) {
    throw new Error('Invalid Resume SLA message.');
  }
  await deliverResumeDeadline(job);
}, {
  visibilityTimeoutSeconds: 120,
  retry: (_, metadata) => ({ afterSeconds: Math.min(1800, 15 * 2 ** Math.min(metadata.deliveryCount, 7)) }),
});
