import { createHash } from 'node:crypto';
import { Query, type Databases, type Models } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { leadProfileUrl } from '@/lib/utils/linkedin-lead-protection';
import { appwriteCacheKey } from '@/lib/server/appwrite-cache-key';
import { createInFlightGroup } from '@/lib/utils/in-flight';

const MAX_INDEX_MATCHES = 100;
const PAGE_SIZE = 100;
const MAX_RECENT_LEADS = 250;
const RETRY_AFTER_MS = 60_000;
const recentReads = createInFlightGroup();
const backlogCooldowns = new Map<string, number>();
type ProfileIndexFailure = 'index-unavailable' | 'recent-lead-backlog' | 'profile-match-limit' | 'appwrite-unavailable' | 'appwrite-rate-limited';

export class ProfileReadBudgetError extends Error {
  constructor(public readonly reason: ProfileIndexFailure = 'index-unavailable') {
    super('Profile checking is busy. Retry in one minute or ask your administrator to refresh the profile index.');
  }
}

export const LEAD_PROFILE_KEY = 'linkedinProfileKey';
export const LEAD_PROFILE_INDEX = 'linkedin_profile_key_idx';
export const LEAD_PROFILE_CHECKPOINT = 'profile-index-v1';
export function leadProfileIndexKey(data: unknown) {
  const url = leadProfileUrl(data);
  return url ? `p_${createHash('sha256').update(url).digest('hex').slice(0, 32)}` : '';
}

type Reads = Pick<Databases, 'getDocument' | 'listDocuments'>;
const candidateFields = ['$id', 'data', 'status', 'ownerId', 'assignedToId', '$updatedAt'];

async function readCheckpoint(db: Reads): Promise<string | null> {
  let marker;
  try { marker = await db.getDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LEAD_PROFILE_CHECKPOINT); }
  catch (error) { if ((error as { code?: number }).code === 404) return null; throw error; }
  if (marker.kind !== LEAD_PROFILE_CHECKPOINT || marker.leadId !== 'ready' || typeof marker.profileUrl !== 'string') return null;
  return Date.parse(marker.profileUrl) <= Date.now() ? marker.profileUrl : null;
}

async function readRecentLeads(db: Reads, since: string) {
  const rows: Models.DefaultDocument[] = [];
  let after: string | undefined;
  for (;;) {
    // Fetch one overflow row without reading the rest of an unexpectedly large backlog.
    const limit = Math.min(PAGE_SIZE, MAX_RECENT_LEADS + 1 - rows.length);
    const page = await db.listDocuments(DATABASE_ID, COLLECTIONS.LEADS, [
      Query.greaterThanEqual('$updatedAt', since), Query.orderAsc('$id'), Query.select(candidateFields), Query.limit(limit),
      ...(after ? [Query.cursorAfter(after)] : []),
    ]);
    rows.push(...page.documents);
    if (page.total > MAX_RECENT_LEADS || rows.length > MAX_RECENT_LEADS) {
      throw new ProfileReadBudgetError('recent-lead-backlog');
    }
    if (page.documents.length < limit) {
      if (page.total > rows.length) throw new ProfileReadBudgetError('appwrite-unavailable');
      return rows;
    }
    const lastId = rows.at(-1)?.$id;
    if (!lastId || lastId === after) throw new ProfileReadBudgetError('appwrite-unavailable');
    after = lastId;
  }
}

function readPreviewDelta(db: Reads, checkpoint: string, key: string) {
  return recentReads(key, async () => {
    try {
      return await readRecentLeads(db, checkpoint);
    } catch (error) {
      if (error instanceof ProfileReadBudgetError && error.reason === 'recent-lead-backlog') {
        if (backlogCooldowns.size >= 8) backlogCooldowns.delete(backlogCooldowns.keys().next().value!);
        backlogCooldowns.set(key, Date.now() + RETRY_AFTER_MS);
      }
      throw error;
    }
  });
}

/** Include every lead changed since the verified checkpoint. Only concurrent previews
 * can share a delta read. Writes always read fresh under their profile lock. */
export async function indexedProfileCandidates(db: Reads, url: string, { preview = false } = {}): Promise<Models.DefaultDocument[] | null> {
  const scope = appwriteCacheKey('profile-index-preview', DATABASE_ID, COLLECTIONS.LEADS, COLLECTIONS.LINKEDIN_LEAD_REGISTRY);
  try {
    const checkpoint = await readCheckpoint(db);
    if (!checkpoint) return null;
    const key = `${scope}:${checkpoint}`;
    if (preview && (backlogCooldowns.get(key) ?? 0) > Date.now()) throw new ProfileReadBudgetError('recent-lead-backlog');

    const entries = await db.listDocuments(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, [
      Query.equal(LEAD_PROFILE_KEY, leadProfileIndexKey({ linkedinProfileUrl: url })),
      Query.equal('kind', 'lead-index'), Query.select(['leadId']), Query.orderAsc('$id'), Query.limit(MAX_INDEX_MATCHES + 1),
    ]);
    if (entries.total > MAX_INDEX_MATCHES || entries.documents.length > MAX_INDEX_MATCHES) {
      throw new ProfileReadBudgetError('profile-match-limit');
    }
    if (entries.total > entries.documents.length) throw new ProfileReadBudgetError('appwrite-unavailable');

    const delta = await (preview ? readPreviewDelta(db, checkpoint, key) : readRecentLeads(db, checkpoint));
    const result = new Map(delta.map(lead => [lead.$id, lead]));
    const historicalIds = [...new Set(entries.documents.map(entry => String(entry.leadId)))].filter(id => !result.has(id));
    if (historicalIds.length) {
      const page = await db.listDocuments(DATABASE_ID, COLLECTIONS.LEADS, [
        Query.equal('$id', historicalIds), Query.select(candidateFields), Query.limit(historicalIds.length),
      ]);
      if (page.total > page.documents.length) throw new ProfileReadBudgetError('appwrite-unavailable');
      for (const lead of page.documents) result.set(lead.$id, lead);
    }
    return [...result.values()];
  } catch (error) {
    const { code, cause } = (error ?? {}) as { code?: number; cause?: { code?: string } };
    if (code === 400) return null; // Missing or in-progress indexes on older installations.
    if (code === 429) throw new ProfileReadBudgetError('appwrite-rate-limited');
    if ([408, 500, 502, 503, 504].includes(code ?? 0) ||
        ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(cause?.code ?? '')) {
      throw new ProfileReadBudgetError('appwrite-unavailable');
    }
    throw error;
  }
}
