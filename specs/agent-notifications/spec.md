# Notifications for the installed web app

The installed Mycellios web app enrolls automatically when the device already
allows Mycellios notifications and reply notifications are enabled. A device that
has not granted permission uses the single system notification prompt.
The existing open-tab and native app channels remain available. iOS requires
installing the PWA on the Home Screen and accepting its notification permission.

The authenticated API binds a subscription to one user, browser installation
and session. Only supported browser push endpoints are accepted. Subscriptions
and outbox payloads are encrypted. Access is limited to system operations.
Delivery rechecks session validity, Space membership and Mico preferences.
It discards results already read and requests that have been resolved or superseded.
A focused Mycellios tab temporarily holds delivery. Native notification preferences
are independent.

The API and worker use the same stable VAPID keys. Deploy the additive migration
before configuring those keys and rolling out the services. The web worker accepts
only bounded, current payloads for its bound account. Clicks stay inside the web
app and route to the intended Space, chat and task where applicable.

Validate registration, ownership, migration and outbox delivery on disposable
PostgreSQL with the notification-device and Web Push database verifiers. Test
navigation and malformed payloads in the web worker. To qualify
the release, opt in on a physical phone, close the installed PWA, finish a turn
from another client and tap the system notification. Confirm it opens the exact
conversation without signing into a different account. Check a private task too.

## What notifies

A notice says what happened: a finished or failed turn, a question, an approval
or takeover, a message or routine run that could not start, a helper or
teammate that failed, a usage or credit limit, or a provider sign-in that is
needed. Mycellios stops at a usage limit instead of waiting for it to reset, so
that notice reports the stop. Hidden previews use fixed text for each kind and
never name the Mico, group or conversation. Older installed workers receive the
refined kinds as a failure with the same privacy.

The current server saves the account's level and Mico overrides. The settings
matrix shows each Mico's inherited level and lets the user restore inheritance.
Turning the server off silences every Mico. The server menu can pause this
device; the separate account pause applies across devices on that server.
“If I’m needed” allows questions, approvals, browser takeovers, sign-in and
usage or credit blockers. Ordinary failures and completions remain in the
conversation. The live client and the push delivery policy use the same kinds;
off-screen run activity carries only the actionable failure category.

Turns started by another Mico finish quietly: no notice and no sound, while the
reply still counts as unread. Their questions, approvals and failures still
alert. A group notifies once per request, when its last member turn ends and the
group has unread replies. Mico-started task reports notify through the main
chat's normal completion. Private task conversations keep notifying; the
account's "Replies in task conversations" switch (on by default) can silence
their finishes and failures, but never their questions or approvals, and
routines follow their own setting. Both pauses offer 15 minutes to 24 hours or
until notifications are turned back on.

When a question, approval or takeover is answered, retired or stopped, the
server closes its notice on the other devices that showed it: installed web
apps through a silent close message and the Android host through a data-only
message. Apple endpoints are skipped because every push there must show an
alert. A focused session still holds every new notice; closes are not held.
Verify the request registry, sweep and closes on disposable PostgreSQL and in
the worker tests. A pending request can still alert after the chat was read.
A new question on the same run supersedes its previous request. The Web Push
worker remembers a close across restarts so a delayed alert cannot reopen it.
A close queued after a late transport acknowledgement is idempotent. FCM
requests and closes remain separate data messages so a close cannot replace
another question in the transport queue. Android remembers the closed request
for the lifetime of its alert. Physical qualification answers a question on one
device and checks that the other device's notice disappears.
## Android notification tray

Android holds admitted foreground pushes in memory only, for at most two minutes.
After a short background grace period it rechecks expiry, account, preferences,
resolved requests and confirmed reads before displaying each retained push.
Reading a chat clears only that chat's reply notices covered by the server's
confirmed message sequence, including delayed pushes. It does not resolve a
question or approval. Pushes received while the app is already in the background
continue through the native Firebase receiver. The Web Push outbox is unchanged.

Android groups child notifications by Space and Mico, or by group conversation.
Each child retains its own tap target. On a physical phone, test a reply during
the app-to-background transition, read one chat with multiple notices present,
and check that another conversation's notification remains and opens its own chat.
