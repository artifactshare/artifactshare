# Meetings

The recorder app on a person's computer shares the minutes of a meeting as a file and saves the transcript and notes beside it. The person finds their recorded meetings on the Meetings page and reads the transcript next to the minutes. Only the person who recorded a meeting sees it in the list and sees its transcript.

## Sub-features

- `meetings-list` lists the person's recorded meetings by day, each with its start time, length and who can view the minutes.
- `meetings-empty` says `No meetings yet` and offers `Get the recorder`.
- `meeting-transcript` opens the `Transcript` panel beside the minutes, with the notes above the utterances.

## How to get to it (user POV)

- Left menu › `Meetings` (`/meetings`) › a meeting's row, which opens its minutes at `/a/<id>`.
- Viewer top bar › `Transcript`, on the minutes of a meeting you recorded. At a phone width it is under `More` › `Transcript`, and the panel is a bottom sheet. `/a/<id>?panel=transcript` opens it directly.
- `/meetings` › `Open the recorder` follows `artifact-share://record`, which only an installed recorder app answers.

## Driving it with Playwright and the CLI

Preconditions:

- The run's `dev.vars` has `meetings` in `DEV_FLAGS` (the `.dev.vars.example` default). Without it `/meetings` answers 404.
- The recorder app is not part of the stack. Sign in as the app does, with the steps under `Installed app` in `delegated-access.md`. A publisher credential, which older versions of the app hold, works too: approve one on `/device` as `approveDevice(page, 'publisher')` does in `scripts/journeys/delegated-access.mjs`.

`open-and-return.mjs` opens the minutes from the list and returns, with the meeting's row written as a fixture. No journey drives the rest. Each step below was driven by hand as `Team member`.

- **Empty list.** `/meetings` has the level 1 heading `Meetings`, `Open the recorder`, and `No meetings yet`.
- **Save a meeting.** With the app's token, `GET /api/v1/connection` has `features.meetings: true`. Make a Markdown file with `POST /api/v1/artifacts`, then `PUT /api/v1/artifacts/<file id>/meeting` with the body below. It answers 200 with `{"artifact_id":"<file id>"}`. With a publisher's bearer token instead, `GET /api/meetings` answers `{"enabled":true}`. Upload a Markdown file with `POST /api/shareables/uploads`, then `PUT /api/meetings/<file id>` with `{"started_at":"<ISO time>","seconds":600,"notes":"…","transcript":[{"start":3,"speaker":"Me","text":"…"}]}`. It answers 200 with the same id. Report this step as a stand-in for the recorder.
- **List.** After a reload, `/meetings` has a link that starts with the title of the minutes and holds the length (`10 min`) and `Only me`.
- **Return.** The opened minutes offer the link `Back` in the header, which leads to `/meetings` with the page number it was opened from, and focuses the row.
- **Transcript.** Follow the link and click `getByRole('button', { name: 'Transcript', exact: true })`. A dialog named `Transcript` says `Only you can see this. People you share the file with cannot.`, then shows `Notes` with the notes, and each utterance with its time (`0:03`), speaker and text.

## Gotchas

- The `PUT` body takes an optional `app_data` object and is otherwise strict: an unknown key in the body or in an utterance answers 400, `validation-failed` from `/api/meetings` and `invalid-request` from `/api/v1`.
- Recording, transcription and writing the minutes happen in the recorder app (`apps/meeting-recorder`), so report them as unverified here.
