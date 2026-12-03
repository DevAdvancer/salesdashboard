import { Query } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import type { createAdminClient } from '@/lib/server/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { appendLeadHistory, type LeadHistoryEntry } from '@/lib/server/lead-history';
import {
  applyLinkedinWithdrawals, listActiveLinkedinRequests, planLinkedinWithdrawals,
  sendLinkedinWithdrawalReport, type LinkedinWithdrawalReportRow, type PlannedLinkedinWithdrawal,
} from '@/lib/server/linkedin-auto-withdraw';
import type { User } from '@/lib/types';
import { getCurrentEasternIsoDate } from '@/lib/utils/eastern-date';
import { logger } from '@/lib/utils/logger';

type Databases = Awaited<ReturnType<typeof createAdminClient>>['databases'];
type BatchResult = { batch: number; after: string; withdrawn: LinkedinWithdrawalReportRow[]; failedCount: number };
type Entry = Pick<LeadHistoryEntry, 'payload'>;
type AppendEvent = (id: string, eventType: string, payload: Record<string, unknown>) => Promise<unknown>;

const BATCH_SIZE = 20;
const WORK_BUDGET_MS = 150_000;
const SLOT_MINUTES = 10;
const ACTIVE_MINUTES = 4;
const HISTORY = COLLECTIONS.LEAD_HISTORY;
export const LINKEDIN_WITHDRAWAL_ACTOR = { id: 'system', name: 'Scheduled LinkedIn withdrawal' };
const BATCH_PLANNED = 'LINKEDIN_WITHDRAWAL_BATCH_PLANNED';
const BATCH_COMPLETED = 'LINKEDIN_WITHDRAWAL_BATCH_COMPLETED';
const REPORT_SENT = 'LINKEDIN_WITHDRAWAL_REPORT_SENT';

function hasCode(error: unknown, code: number) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

export function linkedinWithdrawalWindow(now: Date) {
  if (now.getUTCDay() !== 1 || now.getUTCHours() < 14 || now.getUTCMinutes() % SLOT_MINUTES >= ACTIVE_MINUTES) return null;
  const scheduledAt = new Date(now);
  scheduledAt.setUTCHours(14, 0, 0, 0);
  const slot = (now.getUTCHours() - 14) * 6 + Math.floor(now.getUTCMinutes() / SLOT_MINUTES);
  return { scheduledAt, slot };
}

function reportRow({ request, agentName, reason }: PlannedLinkedinWithdrawal): LinkedinWithdrawalReportRow {
  return { request: { $id: request.$id, company: request.company ?? '', targetUrl: request.targetUrl ?? '' }, agentName, reason };
}

function planRow(entry: PlannedLinkedinWithdrawal): PlannedLinkedinWithdrawal {
  const summary = reportRow(entry);
  const { agentId, accountId, conversationId } = entry.request;
  return { ...summary, request: { ...summary.request, agentId, accountId, conversationId } };
}

function matchesRun(value: unknown, scheduledAt: Date) {
  return typeof value === 'string' && Date.parse(value) === scheduledAt.getTime();
}

async function recoverCompleted(
  databases: Databases, planned: PlannedLinkedinWithdrawal[], scheduledAt: Date,
) {
  if (!planned.length) return [];
  const ids = planned.map(entry => entry.request.$id);
  const [audited, current] = await Promise.all([
    listAllDocuments<Pick<LeadHistoryEntry, 'requestId' | 'payload'>>({
      databases: databases.uncachedReads, databaseId: DATABASE_ID, collectionId: HISTORY, requireComplete: true,
      queries: [Query.equal('eventType', 'REQUEST_UPDATE'), Query.equal('actorName', LINKEDIN_WITHDRAWAL_ACTOR.name),
        Query.equal('requestId', ids), Query.greaterThanEqual('occurredAt', scheduledAt.toISOString()), Query.select(['requestId', 'payload'])],
    }),
    listAllDocuments<{ $id: string; withdrawnAt?: string }>({
      databases: databases.uncachedReads, databaseId: DATABASE_ID, collectionId: COLLECTIONS.LINKEDIN_REQUESTS,
      requireComplete: true,
      queries: [Query.equal('$id', ids), Query.select(['$id', 'withdrawnAt'])],
    }),
  ]);
  const completed = new Set(current.filter(request => matchesRun(request.withdrawnAt, scheduledAt)).map(request => request.$id));
  for (const event of audited) {
    const changes = JSON.parse(event.payload).changes;
    if (changes?.status?.to === 'withdrawn' && matchesRun(changes.withdrawnAt?.to, scheduledAt)) completed.add(event.requestId);
  }
  return planned.filter(entry => completed.has(entry.request.$id));
}

async function recheckInactiveAgents(databases: Databases, planned: PlannedLinkedinWithdrawal[]) {
  const ids = [...new Set(planned.filter(entry => entry.reason === 'inactive agent').map(entry => entry.request.agentId))];
  if (!ids.length) return planned;
  const users = await listAllDocuments<Pick<User, '$id' | 'isActive'>>({
    databases: databases.uncachedReads, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS, requireComplete: true,
    queries: [Query.equal('$id', ids), Query.select(['$id', 'isActive'])],
  });
  const inactive = new Set(users.filter(user => user.isActive === false).map(user => user.$id));
  // If an agent was reactivated after the batch was planned, only the ordinary
  // expiration check may withdraw the request.
  return planned.map(entry => entry.reason === 'inactive agent' && !inactive.has(entry.request.agentId)
    ? { ...entry, reason: 'expired request' as const } : entry);
}

async function processBatch(databases: Databases, planned: PlannedLinkedinWithdrawal[], scheduledAt: Date, resumed: boolean) {
  const previouslyCompleted = resumed ? await recoverCompleted(databases, planned, scheduledAt) : [];
  const done = new Set(previouslyCompleted.map(entry => entry.request.$id));
  const pending = planned.filter(entry => !done.has(entry.request.$id));
  const verified = resumed ? await recheckInactiveAgents(databases, pending) : pending;
  const outcome = await applyLinkedinWithdrawals(databases, verified, scheduledAt);
  const failed = new Set(outcome.errors.map(error => error.requestId));
  const recovered = await recoverCompleted(databases, verified.filter(entry => failed.has(entry.request.$id)), scheduledAt);
  return {
    withdrawn: [...previouslyCompleted, ...outcome.withdrawn, ...recovered].map(reportRow),
    failedCount: outcome.errors.length - recovered.length,
  };
}

async function deliverReport(databases: Databases, results: BatchResult[], scheduledAt: Date, sentId: string, append: AppendEvent) {
  const rows = results.flatMap(result => result.withdrawn);
  const failedCount = results.reduce((count, result) => count + result.failedCount, 0);
  const report = await sendLinkedinWithdrawalReport(databases, rows, scheduledAt, { sendEmpty: true, failedCount })
    .catch(error => {
      logger.error('LinkedIn withdrawal report could not be emailed', error);
      return { emailSent: false, recipientCount: 0 };
    });
  if (report.emailSent) await append(sentId, REPORT_SENT, { withdrawn: rows.length, failedCount });
  return { reportEmailSent: report.emailSent, reportRecipientCount: report.recipientCount,
    autoWithdrawn: rows.length, withdrawalErrors: failedCount,
    ...(!report.emailSent && { reportError: 'Report delivery failed. Check Settings recipients and email configuration.' }) };
}

async function readCompletedBatches(databases: Databases, key: string) {
  const completed = await listAllDocuments<Entry>({
    databases: databases.uncachedReads, databaseId: DATABASE_ID, collectionId: HISTORY, requireComplete: true,
    queries: [Query.equal('actorId', key), Query.equal('eventType', BATCH_COMPLETED), Query.select(['payload'])],
  });
  const results = completed.map(event => JSON.parse(event.payload) as BatchResult).sort((a, b) => a.batch - b.batch);
  if (results.some((result, index) => result.batch !== index)) throw new Error('Withdrawal checkpoints are incomplete.');
  return results;
}

export async function runScheduledLinkedinWithdrawal(
  databases: Databases, window: NonNullable<ReturnType<typeof linkedinWithdrawalWindow>>,
) {
  const started = Date.now();
  const { scheduledAt, slot } = window;
  const date = getCurrentEasternIsoDate(scheduledAt);
  const key = `li-withdraw-${date}`;
  const actor = { id: key, name: 'LinkedIn withdrawal job' };
  const read = async (id: string) => databases.uncachedReads.getDocument(DATABASE_ID, HISTORY, id)
    .then(row => {
      if (typeof row.payload !== 'string') throw new Error('Invalid withdrawal history payload.');
      return { payload: row.payload };
    }).catch(error => { if (hasCode(error, 404)) return null; throw error; });
  const append = (id: string, eventType: string, payload: Record<string, unknown>) =>
    appendLeadHistory(databases, { id, eventType, actor, payload });

  const sentId = `${key}-sent`;
  if (await read(sentId)) return { skipped: 'Report already sent.' };

  // Appwrite creates each claim once. A 300-second invocation admitted in the
  // first four minutes cannot overlap the next ten-minute slot.
  try {
    await append(`${key}-slot-${slot}`, 'LINKEDIN_WITHDRAWAL_RUN_CLAIMED', {});
  } catch (error) {
    if (hasCode(error, 409)) return { skipped: 'Withdrawal slot already claimed.' };
    throw error;
  }

  const results = await readCompletedBatches(databases, key);
  let batch = results.length;
  let after = results.at(-1)?.after ?? '';
  let candidates: PlannedLinkedinWithdrawal[] | undefined;
  const sweepId = `${key}-sweep`;
  const sweep = await read(sweepId);
  let scanComplete = Boolean(sweep);
  if (sweep && JSON.parse(sweep.payload).batches !== batch) throw new Error('Withdrawal results are incomplete.');

  while (!scanComplete && Date.now() - started < WORK_BUDGET_MS) {
    const planId = `${key}-p-${batch}`;
    const saved = await read(planId);
    if (!saved && candidates === undefined) {
      const [requests, users] = await Promise.all([
        listActiveLinkedinRequests(databases),
        listAllDocuments<User>({ databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS,
          requireComplete: true, queries: [Query.select(['$id', 'name', 'isActive'])] }),
      ]);
      candidates = planLinkedinWithdrawals(requests.filter(request =>
        request.$id > after && Date.parse(request.$createdAt ?? '') <= scheduledAt.getTime()), users, scheduledAt)
        .map(planRow).sort((a, b) => a.request.$id < b.request.$id ? -1 : 1);
      if (Date.now() - started >= WORK_BUDGET_MS) break;
    }
    const planned = saved ? JSON.parse(saved.payload).planned as PlannedLinkedinWithdrawal[] : candidates?.splice(0, BATCH_SIZE) ?? [];
    if (!planned.length) {
      await append(sweepId, 'LINKEDIN_WITHDRAWAL_SWEEP_COMPLETED', { batches: batch });
      scanComplete = true;
      break;
    }
    if (!saved) await append(planId, BATCH_PLANNED, { planned });
    const result: BatchResult = {
      batch, after: planned[planned.length - 1].request.$id,
      ...await processBatch(databases, planned, scheduledAt, Boolean(saved)),
    };
    await append(`${key}-c-${batch}`, BATCH_COMPLETED, result);
    results.push(result);
    after = result.after;
    batch += 1;
  }
  if (!scanComplete) return { inProgress: true, completedBatches: batch };
  return deliverReport(databases, results, scheduledAt, sentId, append);
}
