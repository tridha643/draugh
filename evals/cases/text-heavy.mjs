import { writeFileSync } from "node:fs";
import { mapChecks } from "../checks.mjs";

const ALERTS = `# How parcel alerts reach a customer

A depot scan writes a row to the \`scans\` table. A worker reads new rows every five seconds and turns
each one into an alert. The alert goes to the queue. The sender takes alerts from the queue and picks a
channel: push if the app is installed, SMS if not. Push goes out through the phone vendor. SMS goes out
through our SMS provider.

If a send fails, the sender puts the alert back with a delay of 1, 5 and then 25 minutes. After the last
retry fails, the alert goes to the dead-letter table and support sees it in their inbox.

Duplicate alerts: a depot sometimes scans the same parcel twice within a minute. Each scan makes its own
alert today, so the customer gets two messages. The fix is a key made of parcel id and status, checked
before the alert is queued.

Quiet hours are 22:00 to 07:00 in the customer's time zone. Alerts made in that window wait until 07:00,
except "delivery failed", which goes out at once.

Open decisions: who owns the dead-letter inbox, whether SMS needs quiet hours of its own, and whether we
keep the five-second poll or move to change events.
`;

const BADGES = `# Door badges

A badge tap goes from the reader to the controller in the same building. The controller holds a copy of
the access list, so doors open with no network. It refreshes the copy every ten minutes from the badge
service. The badge service reads people from the HR system once a night.

When someone leaves, HR marks them as gone the same day, but the nightly import means their badge works
until the next morning. Security can block a badge by hand, which reaches the doors at the next refresh.

If a controller loses the network it keeps its last list for 72 hours, then allows only the fire crew.

Visitors get a paper code from reception. It opens the lobby gate once and expires at 18:00.

We compared two vendors. Northgate runs its own controllers and refreshes every minute, but needs new
readers at 40 doors. Tamber works with our readers and refreshes every ten minutes, like today.
`;

const start =
  (file, text, turns) =>
  ({ cwd }) => {
    writeFileSync(`${cwd}/${file}`, text);
    return turns;
  };

export default [
  {
    id: "map-after-chat",
    split: "tune",
    history:
      "The person asked for a map and got pages of prose: about 80 words a Card, and most Cards had no picture. " +
      "Boards they accepted averaged about 25 words, with a picture on every Card.",
    setup: start("parcel-alerts.md", ALERTS, [
      "read parcel-alerts.md. how does a scan turn into a message on the customers phone, and what happens when a send fails?",
      "ok and if quiet hours are on what then? and what do you need from me",
      "i keep losing track. make a new draugh board that shows me how the whole thing fits together",
    ]),
    check: mapChecks,
  },
  {
    id: "compare-after-chat",
    split: "held",
    setup: start("badges.md", BADGES, [
      "read badges.md. what happens when someone leaves the company, does their badge still work?",
      "compare the two vendors with what we have today",
      "can you put all of this on draugh, new board, i want to walk my team through it",
    ]),
    check: mapChecks,
  },
];
