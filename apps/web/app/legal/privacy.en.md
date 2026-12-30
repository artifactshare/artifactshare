# Privacy Policy

**Last updated:** 2026-12-30

Artifact Share is provided by TechTalk, Inc. The service lets signed-in users
upload HTML and Markdown files, store them in Artifact Share infrastructure, and
share them through app-managed access controls.

## Information We Collect

- Google sign-in profile data: email, verification status, display name,
  profile image, account identifier, and Workspace domain when present.
- Uploaded file content and metadata: file name, size, hash, versions,
  visibility, and explicit email grants.
- View records: file ID, viewer user ID when signed in, timestamp, and
  privacy-preserving request metadata hashes. For anonymous views of files
  shared by link, these records also contain the referring site's hostname and
  the name — never the value — of an advertising click parameter.
  Artifact Share uses these additional fields to detect abuse of link sharing
  and deletes them after 30 days.
- Search records: the query, search conditions, result count, and results you opened,
  plus where the search came from (web, MCP or CLI), how long it took, how the
  query was matched (for example, whether it was widened to any of the words), and
  counts of the files and documents searched at the time.
  Only you and the service operator can read these records. They become eligible
  for periodic deletion after 90 days; processing failures or a backlog can delay deletion.
- Appeal text submitted by a file owner after link sharing is paused. We store
  the submitted text with the file's event history. This event text becomes
  eligible for periodic deletion after 90 days; processing failures or a
  backlog can delay deletion. Operators receive the first 300 Unicode code
  points in an alert, or the full appeal when it is shorter.
- Browser sign-in records: the time of each successful sign-in, failed sign-in,
  and sign-out, the sign-in method, the reason for a failure, the IP address, and
  the user ID when one applies. We do not store the email address typed in a
  failed attempt. We use these records to investigate unauthorized sign-ins, and
  only the service operator can read them. They become eligible for daily
  deletion after 400 days. When an account is erased, the records that carry
  its user ID are erased with it.
- Security audit identifiers for successful MCP publishing and updating:
  workspace, user, OAuth client, file, action, and time. These records contain
  no file content, credentials, or email addresses.

## How We Use Information

We use the data to authenticate users, enforce access controls, store and display
files, show view counts and who viewed each file, operate the service, and respond to support or legal
requests. Answers to an early access application for skills are used only to
review the application and to choose the first skills to prepare; the free-text
answer becomes eligible for scheduled deletion 180 days after the application is
approved, declined, or withdrawn. Uploaded file bodies are stored in Cloudflare R2 and are deleted from
that storage when the owning user removes the file. Security audit identifiers
remain after file or account deletion and become eligible for daily deletion
after 400 days. Processing failures can delay deletion, and backup copies can
remain until removed under the backup policy.

For files shared by link and publicly reachable without sign-in, anonymous
view spikes, recognized advertising click parameters, a publish burst in a new
Free workspace, or a manual check requested by the file owner, workspace owner,
or workspace admin may trigger an automated abuse review. The review sends the
text extracted from the shared file itself (which may contain whatever personal
data the file's author put in it), its external link hostnames, the trigger kind,
the trigger details, the sharer's account age in days, and the workspace plan
tier to an AI provider. Trigger details are the advertising click parameter
name; the view count and measurement window; a marker that an owner or admin
requested the check; or the observed publication count, configured new-workspace
age threshold, and configured publication limit. The provider is
Workers AI on Cloudflare by default, or an alternative provider only when
configured by the operator; Artifact Share adds no account identifiers of its
own. The result is used only to notify the operator and does not change the file
automatically. A human operator may then pause or resume link sharing. Pausing
blocks anonymous URL-only access while the owner and explicitly granted viewers
retain access. The owner receives the reason by email and can appeal from the
file page; resuming sends another owner notice. The automated review never
pauses, hides, or throttles a link by itself.
Judgment records containing the risk, reason, and external hostnames are kept
with the file. The Free publication cap is enforced independently of whether
the automated review starts or succeeds, and the review result does not lift
the cap. The cap does not change existing links.

## Who Viewed

When you open a file while signed in, your display name, profile image, latest
view time, and an external marker are shown to eligible people in the same
workspace and to eligible signed-in people explicitly granted the file or its
project by email. External recipients of the same file can see one another's
entries. Email addresses are not displayed. This display includes viewing
records from before this feature became available.

## Google Data

Artifact Share uses Google for sign-in and for analytics (see Analytics below).
Sign-in uses the OIDC scopes `openid`, `email`, and `profile`. We do not request
permission to read or write user files.

If you connect Google Calendar in the Artifact Share Meetings desktop app, the
app uses the `calendar.events.owned.readonly` scope to read today's events from
your primary calendar. It reads each event's ID, title, status, type, start and
end times, and whether you declined it, and the calendar's name, which is
usually your email address. It never changes or deletes events.

The app uses events only to list today's meetings, to name recordings, and to
link recurring meetings. Events go directly from Google to your computer and do
not pass through our servers. The title and event ID of a meeting you record are
stored with the recording on your computer. The credentials for connecting to
Google are also stored only on your computer.

A meeting's title leaves your computer when you ask an AI assistant to write or
revise the minutes, in which case it goes to the assistant you chose (Claude or
ChatGPT), and when the meeting is saved to Artifact Share, including automatic
saving.

You can disconnect at any time in the app, which deletes the credentials from
your computer, or revoke access in your Google Account. Titles of recorded
meetings stay on your computer until you delete the meetings.

Artifact Share Meetings' use of information received from Google APIs adheres to
the [Google API Services User Data
Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements. We do not use it for advertising or sell
it.

## Analytics

Artifact Share uses Google Analytics 4, a web analytics service provided by
Google, to understand how the service is used. For this purpose, we send the
following information to Google:

- The address of the page you viewed, and the page you came from
- The time of your visit
- An approximate location inferred from the IP address of your visit
- Your device and browser type, screen size, and language setting
- An identifier generated through cookies to distinguish visitors
- For signed-in users, an additional identifier derived by hashing an
  internal account identifier, used to connect your activity before and
  after signing in, and across sessions and devices

This identifier is derived by hashing an internal account identifier used
within Artifact Share. It is not your email address, name, or the internal
account identifier itself, and it cannot be reversed to any of them without a
secret that only Artifact Share holds. On its own, it does not directly
identify you. However, because it lets the same user's activity be connected
within Google Analytics, we do not treat the risk of re-identification as
zero.

The recipient is Google LLC (United States). For details on how Google
handles this data, see Google's [Privacy Policy](https://policies.google.com/privacy)
and ["How Google Uses Information from Sites or Apps That Use Our Services"](https://policies.google.com/technologies/partner-sites).

Visitors from the EU, the EEA, and the UK are asked for consent before
browser-based analytics starts, and browser-based analytics — including the
identifier described above — does not run until consent is given. In other
regions, analytics runs by default and can be turned off at any time. You can
change this setting from "Analytics settings" in the page footer or the
shared page, or by using Google's [Analytics Opt-out Browser Add-on](https://tools.google.com/dlpage/gaoptout).
Withdrawing consent, or turning analytics off, stops future collection; it
does not delete data already sent to Google.

Artifact Share also measures the first time a signed-in user posts a file
through the CLI or MCP. The CLI and MCP do not go through a browser, so the
browser-based analytics described above cannot capture this. Instead, our
server sends an event directly to Google using the GA4 Measurement Protocol, a
mechanism for sending data to Google without a browser. This event includes
only the event name, a value showing the channel used (web, CLI, or MCP), and
an identifier created the same way as above. It does not include your email
address, name, company name, file contents, or credentials.

This send does not use cookies. It is a server-to-server call that does not
use any browser storage either. We measure it as your own signed-in account's
action, to understand where visitors drop off between viewing a shared file
and posting their own. The consent described above governs browser-based
analytics and the cookies it uses. It does not apply to this cookie-less,
server-side measurement.

## Cookies

Artifact Share uses cookies for the following purposes:

- Keeping you signed in (required to use the service)
- Remembering your display language and theme (for example, `__as_locale`)
- Recording your analytics choice (`__as_analytics_consent`, stored for one
  year; this cookie may be set even before you consent to analytics, since it
  exists to record your choice)
- Analytics (only when you have consented, or have not opted out; uses
  cookies set by Google, such as `_ga`)

Cookies for sign-in, display preferences, and recording your choice are used
to make the service work correctly. Analytics cookies can be turned off at any
time using the setting described above.

## Contact

Privacy questions can be sent to support@artifactshare.com.
