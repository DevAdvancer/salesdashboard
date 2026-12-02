import { format, parseISO, subDays } from 'date-fns';
import { NextResponse } from 'next/server';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { sendDailyTeamTargetEmails } from '@/lib/server/target-assignment-email';
import { getCurrentEasternIsoDate } from '@/lib/utils/eastern-date';
import { easternDayBounds } from '@/lib/utils/reporting-period';
import { logger } from '@/lib/utils/logger';

const easternHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' });

export const maxDuration = 300;

/** 9 AM Eastern: email each team whose target or split changed the previous day. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // Vercel schedules are UTC: 9 AM Eastern is 13:00 in EDT and 14:00 in EST.
  // Both hours invoke this route; skip the inactive hour before any reads.
  const now = new Date();
  if (easternHour.format(now) !== '09') return NextResponse.json({ ok: true, skipped: 'Not 9 AM Eastern' });

  const yesterday = format(subDays(parseISO(getCurrentEasternIsoDate(now)), 1), 'yyyy-MM-dd');
  try {
    const { databases } = await createAdminClient({ systemActor: { id: 'system', name: 'Team target email' } });
    databases.clearReadCacheForCollection(COLLECTIONS.USERS);
    databases.clearReadCacheForCollection(COLLECTIONS.MONTHLY_TARGETS);
    databases.clearReadCacheForCollection(COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS);
    const result = await sendDailyTeamTargetEmails(databases, easternDayBounds(yesterday, yesterday));
    const ok = result.failed === 0;
    return NextResponse.json({ ok, day: yesterday, ...result }, { status: ok ? 200 : 500 });
  } catch (error) {
    logger.error('Team target email run failed', error);
    return NextResponse.json({ ok: false, error: 'Team target emails could not complete.' }, { status: 500 });
  }
}
