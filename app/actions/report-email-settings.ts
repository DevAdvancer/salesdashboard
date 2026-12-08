'use server';

import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { getAuthenticatedAccount, getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { listPersonTargets, sendPersonTargetEmail } from '@/lib/server/target-assignment-email';
import { getReportEmails, parseReportEmails, REPORT_EMAIL_MANAGER, REPORT_EMAIL_SETTINGS_ID } from '@/lib/server/report-email-settings';

async function assertReportEmailManager() {
  const [account, user] = await Promise.all([getAuthenticatedAccount(), getAuthenticatedUserDoc()]);
  if (user.role !== 'admin' || account.email.toLowerCase() !== REPORT_EMAIL_MANAGER || user.email.toLowerCase() !== REPORT_EMAIL_MANAGER) {
    throw new Error('You are not allowed to manage report recipients.');
  }
}

export async function getReportEmailSettingsAction() {
  await assertReportEmailManager();
  return getReportEmails();
}

export async function saveReportEmailSettingsAction(value: string) {
  await assertReportEmailManager();
  if (value.length > 4000) throw new Error('The recipient list is too long.');
  const emails = parseReportEmails(value);
  if (emails.length > 50) throw new Error('Use no more than 50 email addresses.');
  const { databases } = await createAdminClient();
  const data = { emails: emails.join(',') };
  try {
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.REPORT_EMAIL_SETTINGS, REPORT_EMAIL_SETTINGS_ID, data);
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 404) throw error;
    await databases.createDocument(DATABASE_ID, COLLECTIONS.REPORT_EMAIL_SETTINGS, REPORT_EMAIL_SETTINGS_ID, data);
  }
  return emails;
}

function assertMonthKey(monthKey: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) throw new Error('Choose a valid month.');
}

/** Everyone with a Sales target for the month, for the one-by-one target emails in Settings. */
export async function listTargetEmailRecipientsAction(monthKey: string) {
  await assertReportEmailManager();
  assertMonthKey(monthKey);
  const { databases } = await createAdminClient();
  const people = await listPersonTargets(databases, monthKey);
  return people.map(({ targetId, userId, name, email, amount, metric, isTeamLead, teamLeadName }) =>
    ({ targetId, userId, name, email, amount, metric, isTeamLead, teamLeadName }));
}

/** Sends one person their own target email. Amounts are re-read on the server. */
export async function sendTargetEmailToPersonAction(input: { monthKey: string; targetId: string; userId: string }) {
  await assertReportEmailManager();
  assertMonthKey(input.monthKey);
  const { databases } = await createAdminClient();
  return sendPersonTargetEmail(databases, input);
}
