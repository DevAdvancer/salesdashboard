jest.mock('node-appwrite', () => ({ Query: {
  equal: (field: string, value: unknown) => `${field}=${JSON.stringify(value)}`,
  greaterThanEqual: (field: string, value: string) => `${field}>=${value}`,
  lessThan: (field: string, value: string) => `${field}<${value}`,
  or: (queries: string[]) => `or(${queries.join(',')})`,
  orderAsc: (field: string) => `asc:${field}`, orderDesc: (field: string) => `desc:${field}`,
  select: (fields: string[]) => `select:${fields.join(',')}`,
} }));
jest.mock('@/lib/server/current-user', () => ({ getAuthenticatedUserDoc: jest.fn() }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/appwrite-pagination', () => ({ listAllDocuments: jest.fn() }));
jest.mock('@/lib/server/beta-feature-access', () => ({ hasBetaFeatureAccess: jest.fn().mockResolvedValue(true) }));

import { addLinkedinConversationMessageAction, exportLinkedinConversationsAction, exportLinkedinConversationReportAction,
  listLinkedinConversationsAction } from '@/app/actions/linkedin/conversations';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import type { LinkedinRequest, User } from '@/lib/types';
import fc from 'fast-check';

const databases = { clearReadCacheForCollection: jest.fn(), getDocument: jest.fn(), createDocument: jest.fn() };
const viewer = { $id: 'tl', name: 'Team Lead', role: 'team_lead', department: 'sales' } as User;
const request: LinkedinRequest = { $id: 'request', agentId: 'agent', accountId: 'sudo', teamLeadId: 'tl', company: 'Company',
  targetUrl: 'https://www.linkedin.com/in/jane-doe', dateSent: '2026-11-01T00:00:00.000Z', acceptedAt: '2026-11-12T18:00:00.000Z',
  conversationId: 'attempt', status: 'accepted' };
const today = { start: '2026-11-12', end: '2026-11-12' };
const list = jest.mocked(listAllDocuments);

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getAuthenticatedUserDoc).mockResolvedValue(viewer);
  jest.mocked(createAdminClient).mockResolvedValue({ databases } as never);
  list.mockResolvedValue([]);
});

afterEach(() => jest.useRealTimers());

it('uses the requested day and event date for both lists, without loading names or transcripts for an empty day', async () => {
  const empty = { rows: [], nextCursor: null, focused: null };
  await expect(listLinkedinConversationsAction({ ...today, mode: 'sent' })).resolves.toEqual(empty);
  await expect(listLinkedinConversationsAction({ ...today, mode: 'accepted' })).resolves.toEqual(empty);
  expect(list.mock.calls).toHaveLength(4);
  expect(list.mock.calls.map(([options]) => options.queries.join(' '))).toEqual([
    expect.stringContaining('dateSent>=2026-11-12T00:00:00.000Z dateSent<2026-11-13T00:00:00.000Z'),
    expect.stringContaining('dateSent>=2026-11-12T00:00:00.000Z dateSent<2026-11-13T00:00:00.000Z'),
    expect.stringContaining('acceptedAt>=2026-11-12T05:00:00.000Z acceptedAt<2026-11-13T05:00:00.000Z'),
    expect.stringContaining('acceptedAt>=2026-11-12T05:00:00.000Z acceptedAt<2026-11-13T05:00:00.000Z'),
  ]);
});

async function mockPage<T>(options: Parameters<typeof list>[0], rows: T[]) {
  const scoped = options.matches ? rows.filter(options.matches) : rows;
  const filtered = options.filterPage ? await options.filterPage(scoped) : scoped;
  return filtered.slice(0, options.take);
}

it.each(['JANE DOE', 'https://linkedin.com/in/jane-doe/?trk=search', 'Alex Sender'])('searches scoped accepted results by %s', async search => {
  list.mockImplementation(async options => {
    if (options.collectionId === COLLECTIONS.LINKEDIN_REQUESTS) {
      return mockPage(options, [request, { ...request, $id: 'other', agentId: 'other', teamLeadId: 'different-team' }]);
    }
    return options.collectionId === COLLECTIONS.USERS ? [{ $id: 'agent', name: 'Alex Sender' }] : [];
  });
  await expect(listLinkedinConversationsAction({ ...today, mode: 'accepted', search })).resolves.toMatchObject({
    rows: [expect.objectContaining({ id: 'attempt', agent: 'Alex Sender', dateSent: request.dateSent })],
  });
});

it('pages across live and archived attempts, skipping withdrawals and stale archive copies', async () => {
  const live = Array.from({ length: 11 }, (_, index) => ({ ...request, $id: `live-${index}`, conversationId: `attempt-${index}` }));
  const legacyWithdrawal = { ...request, $id: 'withdrawn', isActive: false, withdrawnAt: '2026-11-12T19:00:00.000Z' };
  const archived = { ...request, $id: 'no-longer-live', conversationId: 'archived-attempt', acceptedAt: '2026-11-12T19:00:00.000Z' };
  list.mockImplementation(async options => {
    if (options.collectionId === COLLECTIONS.LINKEDIN_REQUESTS) {
      if (options.queries.some(query => query.startsWith('$id='))) return [legacyWithdrawal];
      return mockPage(options, options.cursorAfter ? live.slice(9) : [legacyWithdrawal, ...live]);
    }
    if (options.collectionId === COLLECTIONS.LINKEDIN_CONVERSATIONS) return mockPage(options, [
      { $id: 'archive-a', payload: JSON.stringify(archived) },
      { $id: 'archive-b', payload: JSON.stringify({ ...legacyWithdrawal, isActive: true, withdrawnAt: null }) },
      { $id: 'archive-c', payload: JSON.stringify({ ...archived, conversationId: 'withdrawn-attempt', status: 'withdrawn' }) },
    ]);
    return [{ $id: 'agent', name: 'Alex Sender' }];
  });
  const filters = { ...today, mode: 'accepted' as const };
  const first = await listLinkedinConversationsAction(filters);
  expect(first.rows.map(row => row.id)).toEqual(['archived-attempt', ...live.slice(0, 9).map(row => row.conversationId)]);
  expect(first.nextCursor).toEqual({ current: 'live-8', archive: null });
  list.mockClear();
  const second = await listLinkedinConversationsAction({ ...filters, cursor: first.nextCursor! });
  expect(second.rows.map(row => row.id)).toEqual(['attempt-9', 'attempt-10']);
  expect(second.nextCursor).toBeNull();
  expect(list.mock.calls[0][0].cursorAfter).toBe('live-8');
  expect(list.mock.calls.some(([options]) => options.collectionId === COLLECTIONS.LINKEDIN_CONVERSATIONS)).toBe(false);
});

it('exports both the used sudo account and its main account with the invitation and messages', async () => {
  list.mockImplementation(async options => {
    if (options.collectionId === COLLECTIONS.LINKEDIN_REQUESTS) return [request];
    if (options.collectionId === COLLECTIONS.USERS) return [{ $id: 'agent', name: 'Alex Sender' }];
    if (options.collectionId === COLLECTIONS.LINKEDIN_ACCOUNTS) return options.queries.includes('$id=["sudo"]')
      ? [{ $id: 'sudo', idName: 'Sudo ID', mainAccountId: 'main', accountType: 'sudo' }]
      : [{ $id: 'main', idName: 'Main ID' }];
    return options.queries.includes('kind="archive"') ? [] : [
      { kind: 'invitation', conversationId: 'attempt', payload: 'Initial text' },
      { kind: 'message', conversationId: 'attempt', payload: '{"text":"Follow-up","date":"2026-11-12"}' },
    ];
  });
  await expect(exportLinkedinConversationsAction({ ...today, mode: 'accepted' }, ['attempt'])).resolves.toEqual([
    expect.objectContaining({ agent: 'Alex Sender', mainAccount: 'Main ID', mainAccountId: 'main',
      sudoAccount: 'Sudo ID', sudoAccountId: 'sudo', initialText: 'Initial text', messages: [expect.objectContaining({ text: 'Follow-up' })] }),
  ]);
});

it('saves a long pasted conversation verbatim as one entry and preserves the same entry on retry', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-11-12T16:00:00Z'));
  const input = { requestId: request.$id, conversationId: request.conversationId!,
    id: 'af6ca5b2-4cc2-463e-a899-2dd2f2a7ef07', date: '2026-11-12', direction: 'transcript' as const,
    text: '  Alex: Thanks for connecting!\n\nJane: Please send details.\n' + 'Follow-up details.\n'.repeat(900) + '  ' };
  jest.mocked(getAuthenticatedUserDoc).mockResolvedValue({ ...viewer, $id: request.agentId, role: 'agent' });
  let saved: { payload: string } | undefined;
  databases.createDocument.mockImplementation(async (_database, _collection, _id, data) => {
    if (saved) throw { code: 409 };
    saved = data;
  });
  databases.getDocument.mockImplementation(async (_database, collection) =>
    collection === COLLECTIONS.LINKEDIN_REQUESTS ? request : saved);
  await addLinkedinConversationMessageAction(input);
  await addLinkedinConversationMessageAction(input);
  expect(databases.createDocument.mock.calls[0][2]).toEqual(databases.createDocument.mock.calls[1][2]);
  expect(JSON.parse(saved!.payload)).toMatchObject({ direction: 'transcript', date: input.date, text: input.text });
  await expect(addLinkedinConversationMessageAction({ ...input, text: '🙂'.repeat(16_000) })).rejects.toThrow('too long');
  await expect(addLinkedinConversationMessageAction({ ...input, direction: 'sent' })).rejects.toThrow('Paste conversation');
  expect(databases.createDocument).toHaveBeenCalledTimes(2);
});

it('keeps report exports scoped across admin team filters and forged team-lead selections', async () => {
  const sources = [
    request,
    { ...request, $id: 'own', conversationId: 'own-attempt', agentId: 'tl', teamLeadId: 'senior' },
    { ...request, $id: 'other', conversationId: 'other-attempt', agentId: 'other-agent', teamLeadId: 'other-tl' },
    { ...request, $id: 'resume', conversationId: 'resume-attempt', agentId: 'resume-user', teamLeadId: 'tl' },
  ];
  await fc.assert(fc.asyncProperty(fc.constantFrom('admin', 'developer', 'monitor', 'operations', 'team_lead'), fc.constantFrom(null, 'tl', 'other-tl'),
    async (role, selectedTeam) => {
      jest.mocked(getAuthenticatedUserDoc).mockResolvedValue({ ...viewer, role });
      list.mockImplementation(async ({ collectionId, queries }) => {
        if (collectionId === COLLECTIONS.LINKEDIN_REQUESTS) return sources;
        if (collectionId === COLLECTIONS.USERS) return [{ $id: 'agent', name: 'Agent' },
          { $id: 'other-agent', name: 'Other Agent' }, { $id: 'tl', name: 'Team Lead' },
          { $id: 'resume-user', name: 'Resume User', department: 'resume' }];
        if (collectionId === COLLECTIONS.LINKEDIN_CONVERSATIONS && !queries.includes('kind="archive"')) return [
          { kind: 'invitation', conversationId: 'attempt', payload: 'Initial text' },
        ];
        return [];
      });
      const team = role === 'team_lead' ? viewer.$id : selectedTeam;
      const result = await exportLinkedinConversationReportAction({ ...today, teamLeadId: selectedTeam });
      const expected = sources.filter(row => row.agentId !== 'resume-user' &&
        (!team || row.agentId === team || row.teamLeadId === team));
      expect(result.map(row => row.id).sort()).toEqual(expected.map(row => row.conversationId).sort());
      if (role === 'operations') expect(result.every(row => !row.canAppend)).toBe(true);
      if (result.some(row => row.id === request.conversationId)) {
        expect(result.find(row => row.id === request.conversationId)?.initialText).toBe('Initial text');
      }
    }), { numRuns: 40 });
  jest.mocked(getAuthenticatedUserDoc).mockResolvedValue({ ...viewer, role: 'agent' });
  await expect(exportLinkedinConversationReportAction(today)).rejects.toThrow('Only team leads and leadership');
});

it('keeps Operations conversation access read-only even for a formerly owned request', async () => {
  jest.mocked(getAuthenticatedUserDoc).mockResolvedValue({ ...viewer, role: 'operations' });
  databases.getDocument.mockResolvedValue({ ...request, agentId: viewer.$id });
  await expect(addLinkedinConversationMessageAction({
    requestId: request.$id, conversationId: request.conversationId!,
    id: 'af6ca5b2-4cc2-463e-a899-2dd2f2a7ef07', date: '2026-11-12', direction: 'sent', text: 'Update',
  })).rejects.toThrow('Only the agent');
  expect(databases.createDocument).not.toHaveBeenCalled();
});
