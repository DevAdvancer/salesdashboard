import { buildDailyReport } from "@/lib/server/daily-report";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/server/appwrite";
import { listHolidayDateKeys } from "@/lib/server/holiday-calendar";
import { getTodayEst } from "@/lib/utils/est-date";
import { isWorkingDateKey } from "@/lib/utils/holiday-calendar";
import { sendNotificationEmail } from "@/lib/server/email-service";
import { getReportEmails } from "@/lib/server/report-email-settings";

function getAuthorizationToken(request: NextRequest) {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function isAuthorized(request: NextRequest) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const provided = getAuthorizationToken(request) ?? request.headers.get("x-cron-secret");
  return Boolean(provided) && provided === expected;
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Vercel schedules are UTC: 5 PM Eastern is 21:00 in EDT and 22:00 in EST.
  // Both hours invoke this route; skip the inactive hour before any data reads.
  const easternHour = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(new Date());
  if (easternHour !== "17") {
    return NextResponse.json({ ok: true, skipped: true, reason: "Not 5 PM Eastern" });
  }

  const { databases } = await createAdminClient();
  const todayKey = getTodayEst();
  const holidays = await listHolidayDateKeys({ databases, from: todayKey, to: todayKey });
  if (!isWorkingDateKey(todayKey, holidays)) {
    return NextResponse.json({ ok: true, skipped: true, reason: "Not a working day" });
  }

  const reportEmails = await getReportEmails(databases);
  if (reportEmails.length === 0) {
    return NextResponse.json({ ok: true, skipped: true, reason: "No report recipients configured" });
  }
  const { subject, html } = await buildDailyReport(databases, todayKey);
  const toEmails = reportEmails.join(",");
  await sendNotificationEmail({ to: toEmails, subject, html, allowAllRecipients: true });

  return NextResponse.json({ ok: true, sentTo: reportEmails.length });
}
