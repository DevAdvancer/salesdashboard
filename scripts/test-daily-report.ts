import { mkdir, writeFile } from "node:fs/promises";
import dotenv from "dotenv";
import { CRM_PUBLIC_URL } from "@/lib/server/crm-url";
import { renderCrmEmail } from "@/lib/utils/crm-email-template";
import { getTodayEst } from "@/lib/utils/est-date";

async function main() {
  const args = process.argv.slice(2);
  const preview = args[0]?.match(/^--preview=(\d{4}-\d{2}-\d{2})$/);
  if (args.length && (!preview || args.length !== 1)) {
    throw new Error("Use --preview=YYYY-MM-DD to save an unsent daily report.");
  }
  dotenv.config({ path: [".env.local", ".env"], quiet: true });
  const { createAdminClient } = await import("@/lib/server/appwrite");
  const { buildDailyReport } = await import("@/lib/server/daily-report");
  const { databases } = await createAdminClient();
  const day = preview?.[1] ?? getTodayEst();
  const { subject, html } = await buildDailyReport(databases, day);
  if (preview) {
    await mkdir("outputs", { recursive: true });
    await writeFile('outputs/Daily-Report-' + day + '.html',
      renderCrmEmail({ title: subject, html, crmUrl: CRM_PUBLIC_URL }), "utf8");
    return;
  }

  const { sendNotificationEmail } = await import("@/lib/server/email-service");
  await sendNotificationEmail({ to: "abhirup.kumar@vizvainc.com", subject: "[TEST] " + subject, html });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
