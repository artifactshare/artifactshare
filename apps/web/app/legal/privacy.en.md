# Privacy Policy

**Last updated:** 2027-01-02

This page explains what information Artifact Share collects, how we use it, and how long we keep it. Artifact Share is a service for sharing files safely within your company. It is provided by TechTalk, Inc. ("we").

## Key points

- [How we use it](#how-we-use-it): To confirm who you are, store and display files, bill for paid plans, improve the service, and more.
- [What other users can see](#what-other-users-can-see): When you open a file while signed in, other users may see your name and profile image. In a workspace that uses the audit log, its owners and admins can see records of views and actions, including email addresses.
- [Services we use](#services-we-use): We use services such as Cloudflare to store and process information. It may be processed outside Japan.
- [How long we keep it](#how-long-we-keep-it): We keep file contents until the file is deleted. Records are kept for different periods, and some have no time limit.
- [Automated checks of shared links](#automated-checks-of-shared-links): To find misuse, AI may automatically check the contents of files shared by link.
- [Analytics](#analytics): We use Google Analytics. You can turn off analytics in your browser at any time.

## Information we collect

| Type                                | What it includes                                                                                                                                                                                                                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account                             | Your email address, name, and the identifier used by your sign-in provider. If you sign in with Google, we also receive your profile image, whether your email address is verified, and your Google Workspace domain. If you sign in with Microsoft, we also receive your organization's identifier and verified domain    |
| Current sign-ins                    | IP address, browser type, and the name of the device you signed in from with the CLI or an app                                                                                                                                                                                                                             |
| Sign-in history                     | When you signed in, failed to sign in, or signed out, the method, the reason for a failure, and the IP address. We do not record the email address typed in a failed attempt                                                                                                                                               |
| Files                               | File contents, names, sizes, versions, access settings, the email addresses you share with, and comments. This includes the transcripts, notes, and minutes of meetings saved to Artifact Share                                                                                                                            |
| Views                               | Which file was opened, when, and by whom if they were signed in. To avoid counting the same person twice, we briefly use values such as the IP address after turning them into a form that cannot be reversed                                                                                                              |
| Views without sign-in               | For files shared by link, we also record the hostname of the referring site and the name of an advertising parameter. We never record the parameter's value                                                                                                                                                                |
| Searches                            | The words and conditions you searched for, the number of results, the files you opened, where you searched (web, CLI, or an AI connection), how long it took, and figures such as how many files were searched                                                                                                             |
| Actions                             | Sharing, changes to members and permissions, adding and deleting files, and posts, updates, and reads by AI connections and bots. We record who did what, to whom, when, and from where (browser, CLI, an AI connection, and so on), with names and email addresses. These records contain no file contents or credentials |
| Audit log                           | Where a workspace on the Business plan uses the audit log, we also record file views and downloads, sign-ins, and use of the audit log itself, with names and email addresses. See "Audit log" under "What other users can see"                                                                                            |
| Reports and requests to check again | What a report about a shared link says, and the request to check again that a file owner sends after link sharing is paused                                                                                                                                                                                                |
| Payment                             | The status of your paid plan and your customer identifier at Stripe, our payment provider. Stripe receives your card number and billing address. We do not store them in our database                                                                                                                                      |
| Early access applications           | What you write in the application form                                                                                                                                                                                                                                                                                     |

## How we use it

We use this information to:

- Confirm who signed in and decide whether they can open a file
- Store, display, and search files
- Show view counts, who viewed a file, and records of actions
- Send notifications and service messages
- Bill for paid plans
- Prevent and investigate misuse
- Respond to questions and legal requests
- Understand how the service is used and improve it

We use the answers in an early access application for skills only to review the application and to choose the first skills to prepare.

## What other users can see

When you open a file while signed in, "Who viewed" shows your name, profile image, the last time you opened it, and a mark if you are from outside the workspace. It does not show your email address.

The people who can see this are those who can open the file and are either in the same workspace or were given the file or its project by email address. People outside the workspace who share the same file can see each other's names. The list also includes views from before this feature was available.

Only you and our operators can see your search records. Only our operators can see the sign-in history that includes IP addresses.

### Audit log

The audit log is a record that lets a company check how its information is handled. It is available to workspaces on the Business plan. The owners and admins of the workspace can see the following records with names and email addresses, and can export them as a CSV file.

- Who viewed or downloaded which file, and when
- Actions such as sharing, member changes, and file deletions
- Successful and failed sign-ins, and sign-outs
- When the audit log was viewed or exported

It includes people outside the workspace who open files from that workspace. Views by people who are not signed in are recorded without identifying them. The audit log does not include IP addresses.

## Services we use

Artifact Share passes the information needed to the services below. It may be processed outside Japan.

| Service               | Used for                                                                 | Information passed                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare            | Storing files and data, delivery, sending email, and checking for misuse | The information the service handles in general                                                                                      |
| Google                | Sign-in and analytics                                                    | What sign-in needs, and the information listed under "Analytics"                                                                    |
| Microsoft             | Sign-in                                                                  | What sign-in needs                                                                                                                  |
| Stripe                | Payment for paid plans                                                   | The workspace identifier and display language. The card number and billing address you enter on Stripe's page go directly to Stripe |
| Slack (if connected)  | Notifications and link previews                                          | File names, excerpts, owners, and links, and the email addresses used to match Slack users                                          |
| GitHub (if connected) | Importing skills                                                         | What the connection needs                                                                                                           |

We also use Slack to notify our own operators.

## How long we keep it

| Information                                                                           | Period                                                                                                                                   |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| File contents, comments, and "Who viewed"                                             | Until the file is deleted. "Who viewed" entries are also removed when the account is erased                                              |
| Referring sites and advertising parameter names from views without sign-in            | 30 days                                                                                                                                  |
| Individual view records, search records, reports, and requests to check again         | 90 days                                                                                                                                  |
| Free-text answers in early access applications                                        | 180 days after the application is approved, declined, or withdrawn                                                                       |
| Sign-in history                                                                       | 400 days. It is erased together with the account if the account is erased                                                                |
| Records of actions by AI connections and bots, and of suspected unauthorized access   | 400 days. They remain after a file or account is deleted                                                                                 |
| Audit log records of file views and downloads                                         | 1 year. They are deleted a month at a time, so they can remain for up to about 13 months. They remain after a file or account is deleted |
| Audit log records of sign-ins and use of the audit log                                | 400 days. They remain after a file or account is deleted                                                                                 |
| Records of actions such as sharing, member and permission changes, and file deletions | Kept with no time limit. The names and email addresses at the time of the action remain after a file or account is deleted               |

When a workspace leaves the Business plan, its audit log is hidden at once. Records of views, downloads, sign-ins, and use of the audit log are deleted 30 days later. If the workspace returns to the Business plan within 30 days, the log continues where it left off.

A scheduled process deletes information after its period ends. Failures or a backlog can delay deletion.

Deleted information stays in backups for a while. It is normally gone within 90 days.

## Automated checks of shared links

Anyone can open a file shared by link without signing in. For this reason, we may automatically check these files for misuse.

### When we check

An AI may automatically check the contents of the file when one of these happens:

- Views without sign-in rise suddenly
- A parameter shows that the file was opened from an advertisement
- A new Free workspace publishes many files in a short time
- The file owner, the workspace owner, or an admin asks for a check

### What we send to the AI provider

When we check a file, we send the following to an AI provider:

- Text extracted from the file. If the file contains personal information, that is included
- The hostnames of external links in the file
- What triggered the check and its details: the name of the advertising parameter, the view count and the time measured, the number of files published and the limits applied, or the fact that a check was requested
- How many days ago the sharer's account was created, and the workspace's plan

The provider is normally Workers AI on Cloudflare. We use another provider only if we configure one. We do not add account identifiers.

### After the check

We use the result only to notify our operators. The automated check never pauses a link or changes a file by itself. An operator looks at the result and may decide to pause or resume link sharing.

### When link sharing is paused

While link sharing is paused, people who only have the link cannot open the file. The owner and people given access by email address still can. We email the reason to the owner, who can ask us to check again from the sharing settings of the file. The notification to our operators includes about the first 300 characters of that request. We also email the owner when link sharing resumes.

### Stored results and the publishing limit

The assessment, its reason, and the external hostnames are kept with the file.

The limit on how many files a Free workspace can publish applies regardless of the result. Reaching it does not affect links you already share.

## Information from Google

### Sign-in

Sign-in with Google uses only the `openid`, `email`, and `profile` scopes. We do not ask for permission to read or write your files in Google Drive or elsewhere.

### Google Calendar

If you connect Google Calendar in the Artifact Share Meetings desktop app, the app uses the `calendar.events.owned.readonly` scope to read today's events from your primary calendar. It reads each event's ID, title, status, type, start and end times, and whether you declined it, and the calendar's name, which is usually your email address. It never changes or deletes events.

The app uses events only to list today's meetings, to name recordings, and to link recurring meetings. Events go directly from Google to your computer and do not pass through our servers. The title and event ID of a meeting you record are stored with the recording on your computer. The credentials for connecting to Google are also stored only on your computer.

A meeting's title leaves your computer in two cases:

- When you ask an AI assistant to write or revise the minutes. It goes to the assistant you chose, Claude or ChatGPT
- When the meeting is saved to Artifact Share, including automatic saving

You can disconnect at any time in the app, which deletes the credentials from your computer, or revoke access in your Google Account. Titles of recorded meetings stay on your computer until you delete the meetings.

Artifact Share Meetings' use of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. We do not use it for advertising or sell it.

## Analytics

We use Google Analytics 4 to understand how the service is used. The recipient is Google LLC (United States).

### What your browser sends

- The address of the page you opened, and the page you came from
- The time of your visit
- An approximate location inferred from your IP address
- Your device and browser type, screen size, and language setting
- A cookie identifier that distinguishes visitors
- If you are signed in, an identifier for your account

The account identifier connects your activity before and after signing in and across devices. We create it by transforming an internal identifier with a key that only we hold. It contains no email address or name, and it cannot be reversed without the key. Because it links one person's activity together, we do not treat the risk of re-identification as zero.

### How to turn it off

Visitors from the EU, the EEA, and the UK are asked for consent first. Browser analytics does not run until they agree. In other regions it runs by default.

You can change this at any time in "Analytics settings", at the bottom of the page or on a shared page. You can also use Google's [Analytics Opt-out Browser Add-on](https://tools.google.com/dlpage/gaoptout). Turning analytics off stops new information from being sent. It does not delete what was already sent to Google.

### What our server sends

We also measure the first time a signed-in user posts a file, to understand where people stop between viewing and posting. Our server sends this directly to Google.

It sends only the event name, how the file was posted (web, CLI, AI connection, or app), and an account identifier created the same way as above. It does not include your email address, name, company name, file contents, or credentials.

For posts from the web, we send this only when browser analytics is on. Posts from the CLI, an AI connection, or an app do not use a browser or cookies, so we send this regardless of the setting above.

For how Google handles information, see its [Privacy Policy](https://policies.google.com/privacy) and ["How Google Uses Information from Sites or Apps That Use Our Services"](https://policies.google.com/technologies/partner-sites).

## Cookies

| Purpose                                                    | Main cookies                               | Period          |
| ---------------------------------------------------------- | ------------------------------------------ | --------------- |
| Keep you signed in                                         | Names starting with `__Secure-better-auth` | While signed in |
| Remember your language, theme, and time zone               | `__as_locale`, `__as_theme`, `__as_tz`     | 1 year          |
| Remember that you saw an update notice                     | `__as_updates_notice`                      | 1 year          |
| Avoid counting a view without sign-in twice                | `__as_viewer`                              | 30 days         |
| Display static sites safely                                | `__Host-as_bnd`                            | 10 minutes      |
| Remember your analytics choice                             | `__as_analytics_consent`                   | 1 year          |
| Analytics (only when on)                                   | Names starting with `_ga`                  | Up to 2 years   |
| Understand the path to sign-up (only when analytics is on) | `__as_first_touch`, `__as_auth_attempt`    | 30 minutes      |

You can turn off analytics cookies at any time in "Analytics settings". The others are used to make the service work correctly. The cookie that remembers your analytics choice may be set before you consent.

## Contact

To ask us to disclose, correct, or delete your information, or to ask about this policy, contact [support@artifactshare.com](mailto:support@artifactshare.com).
