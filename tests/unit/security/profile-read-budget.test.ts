import { indexedProfileCandidates, LEAD_PROFILE_CHECKPOINT, ProfileReadBudgetError } from '@/lib/server/lead-profile-index';
import { findProtectedLinkedinLead } from '@/lib/server/linkedin-lead-protection';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import type { Databases } from 'node-appwrite';
jest.mock('node-appwrite', () => ({ Query: Object.fromEntries(['equal', 'greaterThanEqual', 'select', 'orderAsc', 'limit', 'cursorAfter'].map(method =>
  [method, (...args: unknown[]) => JSON.stringify({ method, args })])) }));
it('bounds an oversized delta and retries immediately when the checkpoint advances', async () => {
  const db = { getDocument: jest.fn(async () => ({ kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: '2026-10-22T00:00:00Z' })),
    listDocuments: jest.fn(async (_database, collection) => collection === COLLECTIONS.LEADS
      ? { total: 40000, documents: Array.from({ length: 100 }, (_, i) => ({ $id: String(i) })) }
      : { total: 0, documents: [] }) } as unknown as Databases;
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/person', { preview: true }))
    .rejects.toMatchObject({ reason: 'recent-lead-backlog' });
  expect((db.listDocuments as jest.Mock).mock.calls[1][2]).toContain(JSON.stringify({ method: 'limit', args: [100] }));
  const reads = (db.listDocuments as jest.Mock).mock.calls.length;
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/another', { preview: true })).rejects.toBeInstanceOf(ProfileReadBudgetError);
  expect(db.listDocuments).toHaveBeenCalledTimes(reads);
  (db.getDocument as jest.Mock).mockResolvedValue({ kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: '2026-10-22T00:05:00Z' });
  (db.listDocuments as jest.Mock).mockResolvedValue({ documents: [], total: 0 });
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/another', { preview: true })).resolves.toEqual([]);
});

it('shares only overlapping previews across profiles and completes the full bounded scan for a write', async () => {
  const checkpoint = { kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready', profileUrl: '2026-10-24T00:00:00Z' };
  const leads = Array.from({ length: 120 }, (_, i) => ({ $id: String(i), status: 'Interested',
    data: JSON.stringify({ linkedinProfileUrl: i === 119 ? 'https://linkedin.com/in/person' : 'https://linkedin.com/in/other' }) }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let firstPageReads = 0;
  const db = { getDocument: jest.fn().mockResolvedValue(checkpoint),
    listDocuments: jest.fn(async (_database, collection, queries: string[]) => {
      if (collection !== COLLECTIONS.LEADS) return { total: 0, documents: [] };
      if (queries.some(query => JSON.parse(query).method === 'cursorAfter')) return { total: leads.length, documents: leads.slice(100) };
      firstPageReads++;
      await gate;
      return { total: leads.length, documents: leads.slice(0, 100) };
    }) } as unknown as Databases;
  const previews = [findProtectedLinkedinLead(db, 'https://linkedin.com/in/person', undefined, { preview: true }),
    findProtectedLinkedinLead(db, 'https://linkedin.com/in/another', undefined, { preview: true })];
  const write = findProtectedLinkedinLead(db, 'https://linkedin.com/in/person');
  release();
  await expect(Promise.all([...previews, write])).resolves.toEqual([leads[119], null, leads[119]]);
  expect(firstPageReads).toBe(2);
  await findProtectedLinkedinLead(db, 'https://linkedin.com/in/person', undefined, { preview: true });
  expect(firstPageReads).toBe(3);
});

it('keeps an oversized exact match from blocking other profiles', async () => {
  const db = { getDocument: jest.fn().mockResolvedValue({ kind: LEAD_PROFILE_CHECKPOINT, leadId: 'ready',
    profileUrl: '2026-10-25T00:00:00Z' }),
    listDocuments: jest.fn().mockResolvedValue({ total: 0, documents: [] })
      .mockResolvedValueOnce({ total: 500, documents: [] }) } as unknown as Databases;
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/oversized', { preview: true }))
    .rejects.toMatchObject({ reason: 'profile-match-limit' });
  await expect(indexedProfileCandidates(db, 'https://linkedin.com/in/another', { preview: true })).resolves.toEqual([]);
});
it('never starts a production full scan when the index is missing', async () => {
  const replacement = jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'production', CRM_ALLOW_FULL_PROFILE_SCAN: 'false', APPWRITE_API_KEY: 'production-budget-test' });
  try {
    expect(Reflect.get(process.env, 'NODE_ENV')).toBe('production');
    const db = { getDocument: jest.fn().mockRejectedValue({ code: 404 }), listDocuments: jest.fn() } as unknown as Databases;
    await expect(findProtectedLinkedinLead(db, 'https://linkedin.com/in/unknown')).rejects.toThrow('refresh the profile index');
    expect(db.listDocuments).not.toHaveBeenCalled();
  } finally {
    replacement.restore();
  }
});
