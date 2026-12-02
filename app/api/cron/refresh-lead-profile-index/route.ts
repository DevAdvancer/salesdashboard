import { NextRequest, NextResponse } from 'next/server';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { securityDatabase } from '@/lib/server/crm-access';
import { LEAD_PROFILE_CHECKPOINT } from '@/lib/server/lead-profile-index';
import { ProfileIndexRefreshError, refreshProfileIndexBatch } from '@/lib/server/lead-profile-index-maintenance';
import { logger } from '@/lib/utils/logger';

export const runtime = 'nodejs';
export const maxDuration = 300;
/** Well inside maxDuration, leaving time for the batch that is already running. */
const CATCH_UP_BUDGET_MS = 120_000;
const MAX_BATCHES_PER_RUN = 20;
export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`)
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const db = securityDatabase();
    let marker;
    try {
      marker = await db.getDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_LEAD_REGISTRY, LEAD_PROFILE_CHECKPOINT);
      if (marker.leadId !== 'ready') return NextResponse.json({ skipped: 'Index has been disabled.' });
    }
    catch (error) {
      if ((error as { code?: number }).code === 404) return NextResponse.json({ skipped: 'Index is not provisioned.' });
      throw error;
    }
    // Drain a burst (bulk reassignments, imports) in this run rather than one batch
    // per 5 minutes, so profile checks never wait behind a growing backlog.
    const started = Date.now();
    let result = await refreshProfileIndexBatch(db, marker);
    let batches = 1;
    while ('hasBacklog' in result && result.hasBacklog && batches < MAX_BATCHES_PER_RUN && Date.now() - started < CATCH_UP_BUDGET_MS) {
      result = await refreshProfileIndexBatch(db, { ...marker, profileUrl: result.checkpoint });
      batches += 1;
    }
    if (('hasBacklog' in result && result.hasBacklog) || result.skipped === 'Profile index refresh already locked.') {
      logger.warn('LinkedIn profile index still catching up', { ...result, batches });
    }
    return NextResponse.json({ ...result, batches });
  } catch (error) {
    logger.warn('LinkedIn profile index refresh failed', {
      code: (error as { code?: number })?.code,
      reason: error instanceof ProfileIndexRefreshError ? error.message : 'Appwrite or refresh error',
    });
    return NextResponse.json({ error: 'Profile index refresh failed; the previous checkpoint remains safe.' }, { status: 503 });
  }
}
