# Resume stage deadlines

The production Vercel deployment uses a delayed Vercel Queue message for each new Resume profile and each saved stage transition. No cron scan or browser timer is required. The queue trigger lives under functions in vercel.json. The old GET scan is removed.

## Deployment

- Use Bun and the committed bun.lock. The queue SDK uses the Vercel deployment identity. Both the publisher and consumer require CRON_SECRET in production. Keep it stable while messages are outstanding. Gmail delivery uses the existing notification mail settings.
- Configure each Resume agent's Team Lead and each Resume TL's Reporting Senior TL under Users. The worker prefers explicit links. When a link is absent it only uses an unambiguous active lead of the required role in the applicable branch scope. Ambiguous cases log a warning instead of sending candidate details to a whole department.
- Only production publishes or delivers jobs. Existing stages at rollout are not scanned or scheduled retroactively. The first new stage save starts an automatic deadline.
- No Appwrite collection, permission or index changes are needed. Development and preview saves never start production timers.

## Behavior and recovery

The scheduler publishes the profile ID, stage, stage start, deadline and signature before committing the stage. A failed publish blocks the stage save after bounded retries. A failed save leaves a message which cannot match the persisted stage start.

No SLA read occurs while scheduling or waiting. At the scheduled deadline a live profile lookup rejects deleted, moved, replaced or previously alerted stages. Old timers can still wake for this check. Valid deadlines resolve the current assignee and leads, then use normal notification and email preferences. Retries after transient failures may repeat due-time reads. Reassignment does not reset elapsed time.

Each recipient's notification ID is derived from the profile, stage, start time and recipient. Only the successful creator attempts email. A repeat delivery can fill missing CRM records without resending previously claimed alerts. The profile completion marker is conditional on the same stage and timestamp. Returning to a stage with a new timestamp starts a fresh deadline.

SMTP does not guarantee exactly-once inbox delivery. The mailer can retry an explicit temporary rejection, but it never blindly resends after an uncertain submission. If a process stops after the bell write or the mail provider fails, consult the Resume mail logs and the provider message trace before considering manual recovery. Queue retries do not replay claimed mail.

Run the focused checks with bun run test --runInBand tests/unit/resume tests/property/resume-calls.test.ts. These tests use simulated time, queue delivery, database operations and email.
