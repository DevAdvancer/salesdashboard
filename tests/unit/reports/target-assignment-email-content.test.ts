/** @jest-environment node */
import { buildTeamTargetEmail, sendDailyTeamTargetEmails } from '@/lib/server/target-assignment-email';

const mockSend = jest.fn();
const mockBounds = jest.fn();
const mockList = jest.fn();
const mockReportEmails = jest.fn();
jest.mock('@/lib/server/email-service', () => ({ sendNotificationEmail: (...args: unknown[]) => mockSend(...args) }));
jest.mock('@/lib/server/reporting-calendar', () => ({ readTargetMonthBound: () => mockBounds() }));
jest.mock('@/lib/server/report-email-settings', () => ({ getReportEmails: () => mockReportEmails() }));
jest.mock('@/lib/server/appwrite-pagination', () => ({ listAllDocuments: (input: { collectionId: string }) => mockList(input.collectionId) }));
jest.mock('node-appwrite', () => ({ Query: { between: jest.fn(), orderAsc: jest.fn(), equal: jest.fn(), select: jest.fn(), limit: jest.fn() } }));

const base = { teamLeadId: 'tl', teamLeadName: 'Tina <Lead>', monthKey: '2026-11', total: 10_000, dates: 'Final target report: Nov 30, 2026.' };

test('lists only people with a target, and shows unsplit plus personal amounts under the team lead', () => {
  const mail = buildTeamTargetEmail({ ...base, splits: [
    { agentId: 'b', name: 'Bob', amount: 3000 }, { agentId: 'a', name: 'Ann', amount: 2000 },
    { agentId: 'z', name: 'Zero', amount: 0 }, { agentId: 'tl', name: 'Tina', amount: 1000 },
  ] });
  expect(mail.subject).toBe("SALES-US Target Report November 2026 - Tina <Lead>'s team");
  expect(mail.html).toContain('Tina &lt;Lead&gt; (Team Lead)</td><td>$5,000</td><td>$1,000 personal + $4,000 not split yet');
  expect(mail.html.indexOf('Ann')).toBeLessThan(mail.html.indexOf('Bob'));
  expect(mail.html).not.toContain('Zero');
  expect(mail.ccAgentIds).toEqual(['a', 'b']);
  expect(mail.text).toContain('- Bob: $3,000');
});

test('a fully split closure target shows no team lead row and uses closures', () => {
  const mail = buildTeamTargetEmail({ ...base, metric: 'closures', total: 5, splits: [{ agentId: 'a', name: 'Ann', amount: 5 }] });
  expect(mail.html).not.toContain('(Team Lead)');
  expect(mail.html).toContain('5 closures');
});

describe('daily run', () => {
  const users = [
    { $id: 'tl', name: 'Tina', email: 'tina@example.com', department: 'sales' },
    { $id: 'a', name: 'Ann', email: 'ann@example.com' }, { $id: 'b', name: 'Bob', email: 'bob@example.com' },
  ];
  const databases = { listDocuments: jest.fn(async () => ({ documents: users })) };
  beforeEach(() => {
    jest.clearAllMocks();
    databases.listDocuments.mockImplementation(async () => ({ documents: users }));
    mockBounds.mockResolvedValue(null);
    mockReportEmails.mockResolvedValue(['admin@example.com']);
    mockSend.mockResolvedValue({ messageId: 'x' });
    mockList.mockImplementation(async (collection: string) => collection === 'monthly_targets'
      ? [{ $id: 't1', teamLeadId: 'tl', monthKey: '2026-11', totalAmount: 5000 }]
      : [{ agentId: 'a', amount: 3000 }, { agentId: 'b', amount: 2000 }]);
  });
  test('sends To the team lead with agents and report recipients in CC', async () => {
    await expect(sendDailyTeamTargetEmails(databases as never, { from: 'f', to: 't' })).resolves.toEqual({ teams: 1, sent: 1, skipped: 0, failed: 0 });
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ to: 'tina@example.com', cc: 'ann@example.com,bob@example.com,admin@example.com' }));
  });
  test('sends nothing when no team changed, and skips an inactive or Resume team lead', async () => {
    mockList.mockResolvedValueOnce([]);
    await expect(sendDailyTeamTargetEmails(databases as never, { from: 'f', to: 't' })).resolves.toMatchObject({ teams: 0, sent: 0 });
    expect(mockReportEmails).not.toHaveBeenCalled();
    databases.listDocuments.mockResolvedValueOnce({ documents: [{ ...users[0], isActive: false } as never, users[1], users[2]] });
    await expect(sendDailyTeamTargetEmails(databases as never, { from: 'f', to: 't' })).resolves.toMatchObject({ sent: 0, skipped: 1 });
    expect(mockSend).not.toHaveBeenCalled();
  });
  test('one failed team is counted without stopping the run', async () => {
    mockSend.mockResolvedValueOnce(null);
    await expect(sendDailyTeamTargetEmails(databases as never, { from: 'f', to: 't' })).resolves.toMatchObject({ failed: 1 });
  });
});
