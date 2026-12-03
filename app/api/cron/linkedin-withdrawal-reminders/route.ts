import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/server/appwrite';
import { LINKEDIN_WITHDRAWAL_ACTOR, linkedinWithdrawalWindow, runScheduledLinkedinWithdrawal } from '@/lib/server/linkedin-withdrawal-job';
import { getRequestCount, withRequestMeter } from '@/lib/server/appwrite-request-meter';
import { logger } from '@/lib/utils/logger';

function isAuthorized(request: NextRequest) {
  const expected = process.env.CRON_SECRET;
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const provided = bearer ?? request.headers.get('x-cron-secret');
  return Boolean(expected && provided && provided === expected);
}

// Retain the existing scheduled URL for deployed cron integrations.
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { result } = await withRequestMeter(runAutomaticWithdrawal);
    return result;
  } catch (error) {
    logger.error('LinkedIn automatic withdrawal failed', error);
    return NextResponse.json({ ok: false, error: 'LinkedIn automatic withdrawal could not complete.' }, { status: 500 });
  }
}

async function runAutomaticWithdrawal() {
  const window = linkedinWithdrawalWindow(new Date());
  if (!window) return NextResponse.json({ skipped: 'Outside the Monday withdrawal window.' });
  const { databases } = await createAdminClient({ systemActor: LINKEDIN_WITHDRAWAL_ACTOR });
  const result = await runScheduledLinkedinWithdrawal(databases, window);
  const ok = !('reportEmailSent' in result) || (result.reportEmailSent && result.withdrawalErrors === 0);
  const status = !ok ? 500 : 'inProgress' in result && result.inProgress ? 202 : 200;
  return NextResponse.json({ ok, ...result, remindersSent: 0, remindersSkipped: true,
    appwriteRequests: getRequestCount() }, { status });
}
