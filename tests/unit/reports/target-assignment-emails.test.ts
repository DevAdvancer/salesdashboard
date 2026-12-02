import { COLLECTIONS } from '@/lib/constants/appwrite';
import { upsertMonthlyTeamTargetAction, replaceMonthlyTargetAssignmentsAction } from '@/app/actions/monthly-targets';

const mockEmail = jest.fn();
const mockExisting = jest.fn();
const mockAssignments = jest.fn();
const mockWrite = jest.fn();
const mockTarget = jest.fn();
jest.mock('node-appwrite', () => ({ ID: { unique: () => 'new' }, Query: {
  equal: jest.fn(), limit: jest.fn(),
} }));
const tl = { $id: 'tl', name: 'Team Lead', email: 'tl@example.com', role: 'team_lead', department: 'sales' };
const agent = { $id: 'agent', name: 'Agent', email: 'agent@example.com', role: 'agent', department: 'sales' };
jest.mock('@/lib/server/target-assignment-email', () => ({ sendTargetAssignmentEmail: (...args: unknown[]) => mockEmail(...args) }));
jest.mock('@/lib/server/current-user', () => ({ assertAuthenticatedUserId: async () => undefined }));
jest.mock('@/lib/services/user-service', () => ({
  getUserByIdOrNull: async () => tl, getAgentsByTeamLead: async () => [agent],
}));
jest.mock('@/lib/server/appwrite-pagination', () => ({ listAllDocuments: () => mockAssignments() }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: async () => ({ databases: {
  getDocument: async (_db: string, collection: string) => collection === COLLECTIONS.USERS
    ? { $id: 'admin', name: 'Admin', role: 'admin' }
    : mockTarget(),
  listDocuments: async () => ({ documents: mockExisting() }),
  updateDocument: (...args: unknown[]) => mockWrite(...args),
  createDocument: (...args: unknown[]) => mockWrite(...args),
  deleteDocument: jest.fn(),
} }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockExisting.mockReturnValue([]);
  mockAssignments.mockResolvedValue([]);
  mockTarget.mockReturnValue({ $id: "target", teamLeadId: "tl", monthKey: "2026-11" });
  mockWrite.mockImplementation(async (_db, _col, id, payload) => ({ $id: id, ...payload }));
});

test('emails the team lead after saving a team target and skips unchanged saves', async () => {
  const input = { actorId: 'admin', teamLeadId: 'tl', monthKey: '2026-11', totalAmount: 5000 };
  await upsertMonthlyTeamTargetAction(input);
  expect(mockEmail).toHaveBeenCalledWith({ email: tl.email, name: tl.name, monthKey: '2026-11', amount: 5000, scope: 'team' });
  expect(mockWrite.mock.invocationCallOrder[0]).toBeLessThan(mockEmail.mock.invocationCallOrder[0]);
  mockEmail.mockClear();
  mockExisting.mockReturnValue([{ $id: 'target', totalAmount: 5000 }]);
  await upsertMonthlyTeamTargetAction(input);
  expect(mockEmail).not.toHaveBeenCalled();
});

test('emails new and changed personal assignments, including a TL assigned by an admin', async () => {
  mockAssignments.mockResolvedValue([{ $id: 'old', agentId: 'agent', amount: 100 }]);
  await replaceMonthlyTargetAssignmentsAction({ actorId: 'admin', monthlyTargetId: 'target', assignments: [
    { agentId: 'agent', amount: 150 }, { agentId: 'tl', amount: 200 },
  ] });
  expect(mockEmail).toHaveBeenCalledTimes(2);
  expect(mockEmail).toHaveBeenCalledWith({ email: tl.email, name: tl.name, monthKey: '2026-11', amount: 200, scope: 'personal' });
  expect(mockEmail).toHaveBeenCalledWith({ email: agent.email, name: agent.name, monthKey: '2026-11', amount: 150, scope: 'personal' });
});

test('does not email unchanged or removed personal assignments', async () => {
  mockAssignments.mockResolvedValue([{ $id: 'old', agentId: 'agent', amount: 100 }, { $id: 'removed', agentId: 'tl', amount: 50 }]);
  await replaceMonthlyTargetAssignmentsAction({ actorId: 'admin', monthlyTargetId: 'target', assignments: [{ agentId: 'agent', amount: 100 }] });
  expect(mockEmail).not.toHaveBeenCalled();
});

test('changing a team target to closures starts a fresh split and sends the new unit', async () => {
  mockExisting.mockReturnValue([{ $id: 'target', totalAmount: 10 }]);
  await upsertMonthlyTeamTargetAction({
    actorId: 'admin', teamLeadId: 'tl', monthKey: '2026-11', totalAmount: 10, metric: 'closures',
  });

  expect(mockWrite).toHaveBeenCalledWith(expect.anything(), COLLECTIONS.MONTHLY_TARGETS, 'target',
    expect.objectContaining({ metric: 'closures', assignmentGroupId: 'new', totalAmount: 10 }));
  expect(mockEmail).toHaveBeenCalledWith(expect.objectContaining({ metric: 'closures', amount: 10 }));
});

test('only a whole-number split for the current assignment group can be saved', async () => {
  mockTarget.mockReturnValue({
    $id: 'target', teamLeadId: 'tl', monthKey: '2026-11',
    metric: 'closures', assignmentGroupId: 'current', totalAmount: 10,
  });
  const input = { actorId: 'admin', monthlyTargetId: 'target', assignments: [{ agentId: 'agent', amount: 3 }] };
  await expect(replaceMonthlyTargetAssignmentsAction({ ...input, assignmentGroupId: 'older' })).rejects.toThrow('target type changed');
  await expect(replaceMonthlyTargetAssignmentsAction({
    ...input, assignmentGroupId: 'current', assignments: [{ agentId: 'agent', amount: 1.5 }],
  })).rejects.toThrow('whole number');
  expect(mockWrite).not.toHaveBeenCalled();

  const result = await replaceMonthlyTargetAssignmentsAction({ ...input, assignmentGroupId: 'current' });
  expect(mockWrite).toHaveBeenCalledWith(expect.anything(), COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS, 'new',
    expect.objectContaining({ monthlyTargetId: 'current', amount: 3 }));
  expect(result[0].monthlyTargetId).toBe('target');
  expect(mockEmail).toHaveBeenCalledWith(expect.objectContaining({ scope: 'personal', metric: 'closures', amount: 3 }));
});
