# Record meetings and write minutes

Artifact Share Meetings is a desktop app that records your meetings and transcribes them on your computer. Claude or ChatGPT, whichever you already use, writes the minutes.

It is a preview. It runs on Windows 11 and on Macs with Apple silicon and macOS 26 or later. The app is in English and Japanese, but it can transcribe only meetings in Japanese for now.

## What it does

- Records meetings in Zoom, Google Meet, Teams, and other apps without adding a bot
- Transcribes your voice and the other people's voices separately
- Turns the transcript into minutes with decisions, to-dos, and what was discussed
- Saves the minutes to Artifact Share, where you can share them with the members of a project

Before you record, ask the other people if they agree to it.

## Get started

1. Download the installer.
   - [Installer for Windows](https://github.com/artifactshare/artifactshare/releases/download/meeting-recorder-preview/ArtifactShareMeetings-Setup.exe)
   - [Installer for Mac](https://github.com/artifactshare/artifactshare/releases/download/meeting-recorder-preview/ArtifactShareMeetings.dmg)
2. Install the app and open it. The preview is not signed, so your computer warns you the first time.
   - On Windows, choose **More info**, then **Run anyway**.
   - On a Mac, close the warning, then choose **Open Anyway** in System Settings > Privacy & Security.
3. Start recording when the meeting begins, and stop when it ends.
4. When the transcript is ready, choose to make the minutes. If Claude Code or Codex is installed and signed in, the app makes them. Otherwise, use Claude or ChatGPT in your browser with the Artifact Share connector added.

The app first downloads about 470 MB of data for transcription. You can record before the download ends.

## Connect Google Calendar

This feature is not available yet. It will be added to the app after Google completes its review.

Connecting is optional. Recording, transcripts, and minutes all work without it. When you connect, the app reads today's events and uses them for these things.

| Use                     | Example                                                           |
| ----------------------- | ----------------------------------------------------------------- |
| List today's meetings   | Choose an event on the new meeting screen and start recording     |
| Name the recording      | The recording gets the name of the event, such as "Weekly sync"   |
| Link recurring meetings | Links to last week's recording and carries over unfinished to-dos |

- The app reads only the name of your primary calendar, usually your email address, and today's events in it. It never adds, changes, or deletes events.
- Events go directly from Google to your computer. They do not pass through the Artifact Share servers. A recording's name that comes from an event is treated as a meeting name and can leave your computer as described below.
- You can disconnect in the app at any time. This removes the credentials for Google from your computer. Names of meetings you recorded stay on your computer until you delete them.

## How your data is handled

| Data                                          | When it leaves your computer                                                                                                                 |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Audio                                         | Never                                                                                                                                        |
| Meeting names, transcripts, notes and minutes | When you ask an AI to write or revise minutes or to answer a question, and when they are saved to Artifact Share, including automatic saving |

If you let an AI agent on your computer read your meetings, what it reads also goes to the AI service that the agent uses.

Only you can view minutes saved to Artifact Share until you share them. The [privacy policy](/privacy) has the details.
