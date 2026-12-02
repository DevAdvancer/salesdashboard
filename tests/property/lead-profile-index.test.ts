import fc from 'fast-check';
import { indexedProfileCandidates, LEAD_PROFILE_CHECKPOINT, LEAD_PROFILE_KEY, leadProfileIndexKey } from '@/lib/server/lead-profile-index';
import { profileIndexPlan, refreshProfileIndexBatch } from '@/lib/server/lead-profile-index-maintenance';
import { leadProfileUrl } from '@/lib/utils/linkedin-lead-protection';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import type { Databases } from 'node-appwrite';

jest.mock('node-appwrite', () => ({ Query: Object.fromEntries(['equal', 'greaterThanEqual', 'lessThan', 'select', 'orderAsc', 'limit', 'cursorAfter', 'or'].map(method =>
  [method, (attribute: unknown, value: unknown) => JSON.stringify({ method, attribute, value })])) }));
const checkpoint = '2026-10-22T12:00:00.000Z';
function matches(row: any, raw: string): boolean {
  const query = JSON.parse(raw);
  if (query.method === 'or') return query.attribute.some((item: string) => matches(row, item));
  if (query.method === 'equal') return (Array.isArray(query.value) ? query.value : [query.value]).includes(row[query.attribute]);
  if (query.method === 'greaterThanEqual') return row[query.attribute] >= query.value;
  if (query.method === 'lessThan') return row[query.attribute] < query.value;
  return true;
}
it('matches a complete scan for legacy fields, changed URLs, missing entries and stale index records', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ slug: fc.integer({ min: 0, max: 8 }), recent: fc.boolean(),
    field: fc.constantFrom('linkedinProfileUrl', 'linkedinProfile', 'field_16') }), { minLength: 10, maxLength: 100 }), async samples => {
    const leads = samples.map((sample, i) => ({ $id: `lead-${i}`, data: JSON.stringify({ [sample.field]: `https://linkedin.com/in/PERSON-${sample.slug}/?trk=legacy` }),
      status: 'Interested', $updatedAt: sample.recent ? '2026-10-23T10:00:00.000Z' : '2026-10-20T10:00:00.000Z' }));
    const entries = leads.map((lead, i) => ({ $id: `index-${i}`, kind: 'lead-index', leadId: lead.$id,
      [LEAD_PROFILE_KEY]: samples[i]!.recent ? 'obsolete-key' : leadProfileIndexKey(lead.data) }));
    const db = { getDocument: jest.fn(async () => ({ kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint })),
      listDocuments: jest.fn(async (_db, collection, queries) => {
        const documents = (collection === COLLECTIONS.LEADS ? leads : entries).filter(row => queries.every((query: string) => matches(row, query)));
        return { total: documents.length, documents };
      }) } as unknown as Databases;
    const url = 'https://www.linkedin.com/in/person-1';
    const candidates = await indexedProfileCandidates(db, url);
    expect(candidates!.filter(lead => leadProfileUrl(lead.data) === url).map(lead => lead.$id).sort())
      .toEqual(leads.filter(lead => leadProfileUrl(lead.data) === url).map(lead => lead.$id).sort());
    const leadQuery = (db.listDocuments as jest.Mock).mock.calls.find(([, collection]) => collection === COLLECTIONS.LEADS)![2];
    expect(leadQuery.some((query: string) => query.includes('greaterThanEqual'))).toBe(true);
  }), { numRuns: 40 });
});

it.each([false, true])('advances a verified backlog safely across batches (shared timestamp: %s)', async tied => {
  const leads = Array.from({ length: 300 }, (_, i) => ({ $id: `lead-${String(i).padStart(3, '0')}`,
    data: '{"linkedinProfileUrl":"https://linkedin.com/in/person"}',
    $updatedAt: new Date(Date.parse(checkpoint) + (tied ? 1 : i + 1)).toISOString() }));
  const registry = new Map<string, any>([[LEAD_PROFILE_CHECKPOINT,
    { $id: LEAD_PROFILE_CHECKPOINT, kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint }]]);
  let hideVerification = true;
  const db = {
    getDocument: jest.fn(async (_database, _collection, id) => registry.get(id)),
    listDocuments: jest.fn(async (_database, collection, queries: string[]) => {
      const source = collection === COLLECTIONS.LEADS ? leads : hideVerification ? [] : [...registry.values()];
      const matching = source.filter(row => queries.every(query => matches(row, query)));
      const parsed = queries.map(query => JSON.parse(query));
      const after = parsed.find(query => query.method === 'cursorAfter')?.attribute;
      const limit = parsed.find(query => query.method === 'limit')?.attribute;
      const offset = after ? matching.findIndex(row => row.$id === after) + 1 : 0;
      return { total: matching.length, documents: matching.slice(offset, offset + limit) };
    }),
    createDocument: jest.fn(async (_database, _collection, id, data) => {
      if (registry.has(id)) throw { code: 409 };
      const row = { $id: id, $createdAt: '2026-10-22T12:01:00.000Z', ...data };
      registry.set(id, row);
      return row;
    }),
    updateDocument: jest.fn(async (_database, _collection, id, data) => { registry.set(id, { $id: id, ...data }); }),
    deleteDocument: jest.fn(async (_database, _collection, id) => { registry.delete(id); }),
  } as unknown as Databases;
  const readMarker = () => registry.get(LEAD_PROFILE_CHECKPOINT);
  await expect(refreshProfileIndexBatch(db, readMarker())).rejects.toThrow('could not be verified');
  expect(readMarker().profileUrl).toBe(checkpoint);
  expect(registry.has('profile-index-refresh')).toBe(false);

  hideVerification = false;
  const first = await refreshProfileIndexBatch(db, readMarker());
  expect(first).toMatchObject({ scanned: tied ? 300 : 250, hasBacklog: true });
  expect(readMarker().profileUrl).toBe(tied ? '2026-10-22T12:00:00.002Z' : leads[250].$updatedAt);
  const second = await refreshProfileIndexBatch(db, readMarker());
  expect(second).toMatchObject(tied ? { skipped: 'No lead changes since the last checkpoint.' } : { scanned: 50, hasBacklog: false });
  expect([...registry.values()].filter(row => row.kind === 'lead-index')).toHaveLength(300);
});

it('returns no historical leads for an unfamiliar profile when nothing changed since verification', async () => {
  const db = { getDocument: jest.fn(async () => ({ kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint })),
    listDocuments: jest.fn(async () => ({ total: 0, documents: [] })) } as unknown as Databases;
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/new-person')).resolves.toEqual([]);
  expect(db.listDocuments).toHaveBeenCalledTimes(2);
});

it('falls back without a ready checkpoint and never treats an index outage as an available profile', async () => {
  const db = { getDocument: jest.fn().mockRejectedValue({ code: 404 }), listDocuments: jest.fn() } as unknown as Databases;
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/person')).resolves.toBeNull();
  (db.getDocument as jest.Mock).mockResolvedValue({ kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint });
  (db.listDocuments as jest.Mock).mockRejectedValue(new Error('offline'));
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/person')).rejects.toThrow('offline');
});

it('writes only separate metadata records and publishes coverage after full verification', async () => {
  const leads = [{ $id: 'lead', data: '{"field_16":"https://linkedin.com/in/person"}', $updatedAt: '2026-10-20T00:00:00.000Z' }];
  const stored = new Map<string, any>();
  const db = {
    listDocuments: jest.fn(async (_database, collection) => ({ documents: collection === COLLECTIONS.LEADS ? leads : [...stored.values()].filter(row => row.kind === 'lead-index') })),
    createDocument: jest.fn(async (_database, collection, id, data) => {
      expect(collection).toBe(COLLECTIONS.LINKEDIN_LEAD_REGISTRY);
      if (stored.has(id)) throw { code: 409 };
      const row = { $id: id, $createdAt: new Date().toISOString(), ...data }; stored.set(id, row); return row;
    }), updateDocument: jest.fn(), deleteDocument: jest.fn(async (_database, collection, id) => { expect(collection).toBe(COLLECTIONS.LINKEDIN_LEAD_REGISTRY); stored.delete(id); }),
  } as unknown as Databases;
  const plan = await profileIndexPlan(db);
  expect(db.createDocument).not.toHaveBeenCalled();
  await plan.apply();
  expect(stored.get(LEAD_PROFILE_CHECKPOINT)).toMatchObject({ leadId: 'ready' });
  expect(leads[0]).not.toHaveProperty(LEAD_PROFILE_KEY);
  expect(db.updateDocument).not.toHaveBeenCalled();
  expect(stored.has('profile-index-refresh')).toBe(false);
});

it('refreshes only changes since the checkpoint instead of rescanning historical leads', async () => {
  const leads = [{ $id: 'historical', data: '{}', $updatedAt: '2020-01-01T00:00:00Z' },
    { $id: 'recent', data: '{"field_16":"https://linkedin.com/in/recent"}', $updatedAt: '2026-10-23T00:00:00Z' }];
  const marker = { $id: LEAD_PROFILE_CHECKPOINT, kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint };
  const stored = new Map<string, any>([[LEAD_PROFILE_CHECKPOINT, marker]]);
  const db = {
    getDocument: jest.fn(async () => marker),
    listDocuments: jest.fn(async (_database, collection, queries) => {
      const source = collection === COLLECTIONS.LEADS ? leads : [...stored.values()];
      const documents = source.filter(row => queries.every((query: string) => matches(row, query)));
      return { documents, total: documents.length };
    }),
    createDocument: jest.fn(async (_database, collection, id, data) => {
      expect(collection).toBe(COLLECTIONS.LINKEDIN_LEAD_REGISTRY);
      if (stored.has(id)) throw { code: 409 };
      const row = { $id: id, $createdAt: new Date().toISOString(), ...data }; stored.set(id, row); return row;
    }),
    updateDocument: jest.fn(async (_database, collection, id, data) => { expect(collection).toBe(COLLECTIONS.LINKEDIN_LEAD_REGISTRY); stored.set(id, { $id: id, ...data }); }),
    deleteDocument: jest.fn(async (_database, _collection, id) => { stored.delete(id); }),
  } as unknown as Databases;
  const plan = await profileIndexPlan(db);
  expect(plan.scanned).toBe(1);
  await plan.apply();
  for (const [, collection, queries] of (db.listDocuments as jest.Mock).mock.calls) {
    if (collection === COLLECTIONS.LEADS) expect(queries.some((query: string) => query.includes('greaterThanEqual'))).toBe(true);
  }
  expect(stored.get(LEAD_PROFILE_CHECKPOINT).leadId).toBe('ready');
});

describe('lock left behind by a run that was killed mid-refresh', () => {
  function lockDb(lockCreatedAt: string) {
    const registry = new Map<string, any>([
      [LEAD_PROFILE_CHECKPOINT, { $id: LEAD_PROFILE_CHECKPOINT, kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: checkpoint }],
      ['profile-index-refresh', { $id: 'profile-index-refresh', kind: 'index-lock', $createdAt: lockCreatedAt }],
    ]);
    const db = {
      getDocument: jest.fn(async (_d, _c, id) => { if (!registry.has(id)) throw { code: 404 }; return registry.get(id); }),
      listDocuments: jest.fn(async (_d, collection) => collection === COLLECTIONS.LEADS
        ? { total: 1, documents: [{ $id: 'lead-1', data: '{}', $updatedAt: '2026-10-22T12:00:00.500Z' }] } : { total: 0, documents: [] }),
      createDocument: jest.fn(async (_d, _c, id, data) => {
        if (registry.has(id)) throw { code: 409 };
        const row = { $id: id, $createdAt: new Date().toISOString(), ...data }; registry.set(id, row); return row;
      }),
      updateDocument: jest.fn(async (_d, _c, id, data) => { registry.set(id, { $id: id, ...data }); }),
      deleteDocument: jest.fn(async (_d, _c, id) => { registry.delete(id); }),
    } as unknown as Databases;
    return { db, registry };
  }
  it('clears a lock older than ten minutes and refreshes instead of skipping forever', async () => {
    const { db, registry } = lockDb(new Date(Date.now() - 11 * 60_000).toISOString());
    const result = await refreshProfileIndexBatch(db, registry.get(LEAD_PROFILE_CHECKPOINT));
    expect(result).toMatchObject({ scanned: 1, hasBacklog: false });
    expect(registry.has('profile-index-refresh')).toBe(false);
    expect(registry.get(LEAD_PROFILE_CHECKPOINT).profileUrl).not.toBe(checkpoint);
  });
  it('never takes over a lock held by a run that may still be working', async () => {
    const { db, registry } = lockDb(new Date(Date.now() - 2 * 60_000).toISOString());
    await expect(refreshProfileIndexBatch(db, registry.get(LEAD_PROFILE_CHECKPOINT)))
      .resolves.toEqual({ skipped: 'Profile index refresh already locked.' });
    expect(db.deleteDocument).not.toHaveBeenCalled();
    expect(registry.get(LEAD_PROFILE_CHECKPOINT).profileUrl).toBe(checkpoint);
  });
});
