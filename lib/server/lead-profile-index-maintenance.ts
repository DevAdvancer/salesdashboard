import { createHash } from 'node:crypto';
import { Query, type Databases, type Models } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { leadProfileUrl } from '@/lib/utils/linkedin-lead-protection';
import { LEAD_PROFILE_CHECKPOINT, LEAD_PROFILE_KEY, leadProfileIndexKey } from '@/lib/server/lead-profile-index';

const LOCK_ID = 'profile-index-refresh';
const BATCH_SIZE = 250;
const MAX_TIMESTAMP_GROUP = 1000;
/** Twice the cron's 300 s maxDuration: an older lock belongs to a run that was killed
 * before its `finally` could delete it, and would otherwise block every later refresh. */
export const STALE_LOCK_MS = 10 * 60_000;
const leadFields = ['$id', 'data', '$updatedAt'];
export class ProfileIndexRefreshError extends Error {}
const entryId = (id: string) => `i_${createHash('sha256').update(id).digest('hex').slice(0, 32)}`;
const wanted = (lead: Models.DefaultDocument) => ({
  id: entryId(lead.$id),
  data: { kind: 'lead-index', leadId: lead.$id, profileUrl: leadProfileUrl(lead.data) || '', [LEAD_PROFILE_KEY]: leadProfileIndexKey(lead.data) },
});

async function readMetadata(db: Databases, leads: Models.DefaultDocument[]) {
  const result: Models.DefaultDocument[] = [];
  for (let offset = 0; offset < leads.length; offset += 100) {
    const page = await db.listDocuments(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, [
      Query.equal('$id', leads.slice(offset, offset + 100).map(lead => entryId(lead.$id))), Query.limit(100),
    ]);
    if (page.total > page.documents.length) throw new ProfileIndexRefreshError('Incomplete profile index metadata read.');
    result.push(...page.documents);
  }
  return result;
}

function neededWrites(leads: Models.DefaultDocument[], existing: Map<string, Models.DefaultDocument>) {
  return leads.filter(lead => leadProfileUrl(lead.data)).map(wanted).filter(row =>
    Object.entries(row.data).some(([key, value]) => existing.get(row.id)?.[key] !== value));
}

async function writeMetadata(db: Databases, writes: ReturnType<typeof neededWrites>, existing: Map<string, Models.DefaultDocument>) {
  for (let offset = 0; offset < writes.length; offset += 5) {
    // Drain the whole group before releasing the maintenance lock on failure.
    const results = await Promise.allSettled(writes.slice(offset, offset + 5).map(row => existing.has(row.id)
      ? db.updateDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, row.id, row.data, [])
      : db.createDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, row.id, row.data, [])));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

/** Advance only through a fully verified time window. Later changes stay in the lookup delta. */
export async function refreshProfileIndexBatch(db: Databases, marker: Models.DefaultDocument) {
  const since = marker.profileUrl;
  if (marker.kind !== LEAD_PROFILE_CHECKPOINT || typeof since !== 'string' || !Number.isFinite(Date.parse(since))) {
    throw new ProfileIndexRefreshError('Invalid profile index checkpoint.');
  }
  const sinceQuery = Query.greaterThanEqual('$updatedAt', since);
  const probe = await db.listDocuments(DATABASE_ID, COLLECTIONS.LEADS, [sinceQuery, Query.select(['$id']), Query.limit(1)]);
  if (!probe.documents.length && !probe.total) return { skipped: 'No lead changes since the last checkpoint.' };

  const takeLock = () => db.createDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LOCK_ID,
    { kind: 'index-lock', profileUrl: LEAD_PROFILE_CHECKPOINT, leadId: 'system' }, []);
  let lock;
  try {
    lock = await takeLock();
  } catch (error) {
    if ((error as { code?: number }).code !== 409) throw error;
    const held = await db.getDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LOCK_ID).catch(() => null);
    if (!held || !(Date.now() - Date.parse(held.$createdAt) > STALE_LOCK_MS)) return { skipped: 'Profile index refresh already locked.' };
    await db.deleteDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LOCK_ID).catch(() => {});
    try { lock = await takeLock(); } catch (retry) {
      if ((retry as { code?: number }).code === 409) return { skipped: 'Profile index refresh already locked.' };
      throw retry;
    }
  }
  try {
    const current = await db.getDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LEAD_PROFILE_CHECKPOINT);
    if (current.leadId !== 'ready' || current.profileUrl !== since) return { skipped: 'Checkpoint changed before refresh.' };
    if (!(Date.parse(lock.$createdAt) > Date.parse(since))) throw new ProfileIndexRefreshError('Invalid profile index refresh timestamp.');

    const readWindow = (until: string, take: number) => listAllDocuments<Models.DefaultDocument>({
      databases: db, databaseId: DATABASE_ID, collectionId: COLLECTIONS.LEADS, requireComplete: true,
      pageLimit: Math.min(BATCH_SIZE + 1, take), take,
      queries: [sinceQuery, Query.lessThan('$updatedAt', until), Query.orderAsc('$updatedAt'), Query.orderAsc('$id'), Query.select(leadFields)],
    });
    let checkpoint = lock.$createdAt;
    let leads = await readWindow(checkpoint, BATCH_SIZE + 1);
    if (leads.length > BATCH_SIZE) {
      const boundary = Date.parse(leads[BATCH_SIZE].$updatedAt);
      if (!Number.isFinite(boundary)) throw new ProfileIndexRefreshError('Invalid lead update timestamp.');
      const first = Date.parse(leads[0].$updatedAt);
      // Never split a group with identical timestamps across verified checkpoints.
      if (first === boundary) {
        checkpoint = new Date(Math.min(boundary + 1, Date.parse(lock.$createdAt))).toISOString();
        leads = await readWindow(checkpoint, MAX_TIMESTAMP_GROUP + 1);
        if (leads.length > MAX_TIMESTAMP_GROUP) throw new ProfileIndexRefreshError('Profile index timestamp group exceeds the refresh budget.');
      } else {
        checkpoint = new Date(boundary).toISOString();
        leads = leads.filter(lead => Date.parse(lead.$updatedAt) < boundary);
      }
    }

    const existing = new Map((await readMetadata(db, leads)).map(row => [row.$id, row]));
    const writes = neededWrites(leads, existing);
    await writeMetadata(db, writes, existing);
    const verified = await readWindow(checkpoint, Math.max(leads.length + 1, 1));
    const metadata = new Map((await readMetadata(db, verified)).map(row => [row.$id, row]));
    if (verified.length > leads.length || neededWrites(verified, metadata).length) {
      throw new ProfileIndexRefreshError('Profile index batch could not be verified.');
    }
    await db.updateDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LEAD_PROFILE_CHECKPOINT,
      { kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint }, []);
    return { scanned: verified.length, indexRecordsWritten: writes.length, checkpoint,
      hasBacklog: Date.parse(checkpoint) < Date.parse(lock.$createdAt) };
  } finally {
    await db.deleteDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LOCK_ID);
  }
}

/** `marker` is the checkpoint document when the caller just read it (skips a re-read). */
export async function profileIndexPlan(db: Databases, marker?: Models.DefaultDocument) {
  let previous: Models.DefaultDocument | null = marker ?? null;
  if (!marker && typeof db.getDocument === 'function') {
    try { previous = await db.getDocument<Models.DefaultDocument>(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LEAD_PROFILE_CHECKPOINT); }
    catch (error) { if ((error as { code?: number }).code !== 404) throw error; }
  }
  const since = previous?.leadId === 'ready' && Number.isFinite(Date.parse(previous.profileUrl)) ? String(previous.profileUrl) : null;
  const readLeads = () => listAllDocuments<Models.DefaultDocument>({ databases: db, databaseId: DATABASE_ID, collectionId: COLLECTIONS.LEADS,
    queries: [...(since ? [Query.greaterThanEqual('$updatedAt', since)] : []), Query.orderAsc('$id'), Query.select(leadFields)], pageLimit: 5000, requireComplete: true, maxDocuments: 100000 });
  const readEntries = async (source: Models.DefaultDocument[]) => {
    if (since) return readMetadata(db, source);
    return listAllDocuments<Models.DefaultDocument>({ databases: db, databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.LINKEDIN_LEAD_REGISTRY, queries: [Query.equal('kind', 'lead-index'), Query.orderAsc('$id')],
    pageLimit: 5000, requireComplete: true, maxDocuments: 100000 });
  };
  const leads = await readLeads();
  const existing = await readEntries(leads);
  const byId = new Map(existing.map(row => [row.$id, row]));
  const writes = neededWrites(leads, byId);
  // Stale entries are harmless: lookup always re-reads and normalizes the live
  // lead. Keeping them avoids delete operations and preserves recovery evidence.
  const plan = createHash('sha256').update(JSON.stringify([since, writes])).digest('hex');
  return { plan, scanned: leads.length, writes, apply: async () => {
    const lockId = LOCK_ID;
    const lock = await db.createDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, lockId,
      { kind: 'index-lock', profileUrl: LEAD_PROFILE_CHECKPOINT, leadId: 'system' }, []);
    try {
    // A plan prepared before another refresh committed must never overwrite its
    // verified metadata. Re-read under the lock before performing any writes.
    if ((await profileIndexPlan(db)).plan !== plan) throw new Error('Index source changed. Run the dry preview again.');
    await writeMetadata(db, writes, byId);
    // Capture BEFORE verification; later changes are always in the delta query.
    const checkpoint = lock.$createdAt; // Appwrite's clock, not the CLI host clock.
    if (!Number.isFinite(Date.parse(checkpoint))) throw new Error('The database did not return a valid checkpoint timestamp.');
    const freshLeads = await readLeads();
    const freshEntries = await readEntries(freshLeads);
    const freshMap = new Map(freshEntries.map(row => [row.$id, row]));
    const misses = freshLeads.filter(lead => {
      if (Date.parse(lead.$updatedAt) >= Date.parse(checkpoint) || !leadProfileUrl(lead.data)) return false;
      const row = wanted(lead);
      return freshMap.get(row.id)?.[LEAD_PROFILE_KEY] !== row.data[LEAD_PROFILE_KEY] || freshMap.get(row.id)?.leadId !== lead.$id;
    });
    if (misses.length) throw new Error(`Index verification failed for ${misses.length} historical records. Checkpoint was not advanced.`);
    const marker = { kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint };
    try { await db.createDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LEAD_PROFILE_CHECKPOINT, marker, []); }
    catch (error) {
      if ((error as { code?: number }).code !== 409) throw error;
      await db.updateDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LEAD_PROFILE_CHECKPOINT, marker, []);
    }
    return { scanned: freshLeads.length, indexRecordsWritten: writes.length, checkpoint };
    } finally { await db.deleteDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, lockId); }
  } };
}
