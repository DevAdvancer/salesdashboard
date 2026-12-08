import { Query, type Databases } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import type { MonthlyTargetMetric } from '@/lib/types';
import { formatTargetValue, monthlyTargetAssignmentGroup } from '@/lib/utils/monthly-target';
import { sendNotificationEmail } from '@/lib/server/email-service';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { readTargetMonthBound } from '@/lib/server/reporting-calendar';
import { calendarMonthWindow } from '@/lib/utils/reporting-period';
import { targetReportEmailDates, targetReportEmailSubject } from '@/lib/utils/target-report-email';

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

export type PersonTarget = {
  targetId: string; userId: string; name: string; email: string; amount: number; metric: MonthlyTargetMetric;
  isTeamLead: boolean; teamLeadName: string; teamTotal: number; note: string;
};

/** A personal email with only this person's target (and the team total for a team lead). */
export function buildPersonTargetEmail(person: PersonTarget, monthKey: string, dates: string) {
  const format = (value: number) => formatTargetValue(value, person.metric);
  const subject = `${targetReportEmailSubject(monthKey)} - ${person.name}`;
  const teamLine = person.isTeamLead ? `Your team's total target: ${format(person.teamTotal)}.` : `Team: ${person.teamLeadName}'s team.`;
  const html = `<p>Hello ${escapeHtml(person.name)},</p><p>Your sales target for this month is <strong>${format(person.amount)}</strong>`
    + `${person.note ? ` (${escapeHtml(person.note)})` : ''}.</p><p>${escapeHtml(teamLine)}</p>`
    + `<p>${escapeHtml(dates)}</p><p>This is an automated CRM notification. Please do not reply.</p>`;
  const text = [`Hello ${person.name},`, ``, `Your sales target for this month: ${format(person.amount)}${person.note ? ` (${person.note})` : ''}`,
    teamLine, ``, dates].join('\n');
  return { subject, html, text };
}

type TargetDoc = { $id: string; teamLeadId: string; teamLeadName?: string | null; monthKey: string; totalAmount: number; metric?: string; assignmentGroupId?: string | null };
type UserDoc = { $id: string; name?: string; email?: string; isActive?: boolean; department?: string };

async function loadTeamPeople(databases: Databases, target: TargetDoc): Promise<PersonTarget[]> {
  const splits = (await listAllDocuments<{ agentId: string; amount: number }>({ databases, databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS, pageLimit: 200, requireComplete: true,
    queries: [Query.equal('monthlyTargetId', monthlyTargetAssignmentGroup({ $id: target.$id, assignmentGroupId: target.assignmentGroupId ?? null }))] }))
    .map(row => ({ agentId: String(row.agentId), amount: Number(row.amount) || 0 }));
  const ids = [...new Set([target.teamLeadId, ...splits.map(split => split.agentId)])];
  const users = new Map((await databases.listDocuments(DATABASE_ID, COLLECTIONS.USERS, [
    Query.equal('$id', ids), Query.select(['$id', 'name', 'email', 'isActive', 'department']), Query.limit(ids.length),
  ])).documents.map(doc => [doc.$id, doc as unknown as UserDoc]));
  const lead = users.get(target.teamLeadId);
  if (!lead || lead.isActive === false || lead.department === 'resume') return [];

  const metric: MonthlyTargetMetric = target.metric === 'closures' ? 'closures' : 'amount';
  const teamTotal = Number(target.totalAmount) || 0;
  const teamLeadName = lead.name || target.teamLeadName || 'Team Lead';
  const given = splits.filter(split => split.amount > 0);
  const personal = given.find(split => split.agentId === target.teamLeadId)?.amount ?? 0;
  const unsplit = Math.max(0, teamTotal - given.reduce((sum, split) => sum + split.amount, 0));
  const format = (value: number) => formatTargetValue(value, metric);
  const people: PersonTarget[] = [];
  const add = (userId: string, amount: number, isTeamLead: boolean, note: string) => {
    const user = users.get(userId);
    if (!user?.email || user.isActive === false || amount <= 0) return;
    people.push({ targetId: target.$id, userId, name: user.name || userId, email: user.email, amount, metric, isTeamLead, teamLeadName, teamTotal, note });
  };
  add(target.teamLeadId, personal + unsplit, true, unsplit > 0 && personal > 0 ? `${format(personal)} personal + ${format(unsplit)} not split yet` : unsplit > 0 ? 'Not split yet' : '');
  given.filter(split => split.agentId !== target.teamLeadId)
    .sort((a, b) => (users.get(a.agentId)?.name || '').localeCompare(users.get(b.agentId)?.name || ''))
    .forEach(split => add(split.agentId, split.amount, false, ''));
  return people;
}

/** Everyone in a Sales team with a target for the month, one row per person. */
export async function listPersonTargets(databases: Databases, monthKey: string) {
  const targets = await listAllDocuments<TargetDoc>({ databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.MONTHLY_TARGETS,
    queries: [Query.equal('monthKey', monthKey), Query.orderAsc('$id')], pageLimit: 100, requireComplete: true });
  const teams = await Promise.all(targets.map(target => loadTeamPeople(databases, target)));
  return teams.flat();
}

/** Re-reads the team from the database and emails one person only (no CC). */
export async function sendPersonTargetEmail(databases: Databases, input: { monthKey: string; targetId: string; userId: string }) {
  const target = await databases.getDocument(DATABASE_ID, COLLECTIONS.MONTHLY_TARGETS, input.targetId) as unknown as TargetDoc;
  if (target.monthKey !== input.monthKey) throw new Error('This target belongs to a different month.');
  const person = (await loadTeamPeople(databases, target)).find(row => row.userId === input.userId);
  if (!person) throw new Error('This person no longer has a target for this month.');
  const period = await readTargetMonthBound(input.monthKey) ?? calendarMonthWindow(input.monthKey);
  const mail = buildPersonTargetEmail(person, input.monthKey, targetReportEmailDates(period));
  return Boolean(await sendNotificationEmail({ to: person.email, ...mail }));
}
