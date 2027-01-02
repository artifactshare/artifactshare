import type { Text } from './ja.tsx'
import { Wide } from './wide.tsx'

const count = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

const LIST = new Intl.ListFormat('en')

export const en: Text = {
  common: {
    cancel: 'Cancel',
    close: 'Close',
    closeNotice: 'Close notification',
    meetings: 'Meetings',
    choose: 'Choose',
    preparing: 'Getting ready',
    undo: 'Undo',
    stop: 'Stop',
    copied: 'Copied',
    copyFailed: 'Could not copy',
    list: (items) => items.join(', '),
    all: (names) => LIST.format(names),
    sentences: (parts) => parts.join(' '),
    withNote: (text, note) => `${text} (${note})`,
  },

  setup: {
    title: 'Getting started',
    mic: 'Microphone check',
    transcription: 'Transcription setup',
    done: 'Done',
    downloadStuck:
      'The download has stopped, and the app keeps trying. You can already record. If this keeps happening, check your network and the free space on this computer.',
    downloading: 'Downloading about 510 MB. You can record before it finishes.',
    progress: 'Download progress',
    calls:
      'While this app is open, it asks whether to record when a meeting starts in Zoom, Teams, or your browser. Recording stops automatically when the meeting ends.',
    trying:
      'Checking. If you are asked to allow the microphone or recording, allow it.',
    tryMic:
      'Checks that your microphone picks up sound. The test sound is not saved.',
    check: 'Check',
    checking: 'Checking',
    heard: 'Your microphone works',
    silent:
      'No sound came from the microphone. Make sure that it is not muted and that this app is allowed to use it, then select “Check” again.',
    failed:
      'The microphone could not be used. Make sure that it is connected and that this app is allowed to use it, then select “Check” again.',
    openMicSettings: 'Open microphone settings',
    settingsFailed:
      'The settings did not open. Search for “microphone” in the settings of this computer to check the permission.',
    startFailed:
      'The recording has not started. Make sure that the microphone is connected and that this app is allowed to use it, then try again.',
  },

  update: {
    section: 'App updates',
    version: (version) => `Version ${version}`,
    check: 'Check for updates',
    checking: 'Checking',
    checkingBody: 'Looking for a new version.',
    downloading: 'Downloading',
    downloadingBody:
      'Downloading the new version. You can update from here when it is done.',
    latest: 'You have the latest version',
    waiting:
      'The new version is ready. You can update from here once the transcript or minutes in progress are done.',
    checkFailed:
      'The app could not check for or download an update. You can keep using this version. Check your network, then try again.',
    afterRecording:
      'After the recording ends, you can see the update check in Settings.',
    title: 'A new version is available',
    action: 'Update',
    updating: 'Updating',
    body: 'The app closes and opens again to update. Your recorded meetings stay as they are.',
    failed:
      'The update did not work. You can keep using this version. Try again later.',
  },

  offer: {
    later: 'Not now',
    laterHint: 'You can also do this later in Settings.',
  },

  settings: {
    title: 'Settings',
    tabs: {
      general: 'General',
      speech: 'Transcription',
      links: 'Connections',
      ai: 'AI',
    },
    language: 'Language',
    languageHint:
      'Used for the app and new minutes. Existing minutes don’t change.',
    languageFailed: 'The language could not be changed. Try again.',
  },

  skill: {
    title: 'Use your meetings with AI agents',
    remove: 'Turn off',
    install: 'Turn on',
    installed: (agents) =>
      `You can ask ${agents} things like “What did we decide in today’s meeting?”`,
    body: (agents) =>
      `Adds a skill that lets ${agents} find and read your meetings. The transcripts and minutes they read are sent to the service of that AI. Audio is never sent.`,
    failed:
      'The setting could not be changed. On a Mac, move the app to the Applications folder, then try again.',
    open: 'View the skill',
    details: 'Skill for AI agents',
    about:
      'A file that teaches AI agents how to find and read your meetings. It is written in Japanese. The transcripts and minutes they read are sent to the service of that AI. Audio is never sent. The app keeps the file up to date, so your edits to it are undone.',
    places: 'Location',
    holds: {
      nothing: 'Not added',
      ours: 'Added',
      other:
        'Another skill with the same name is here, so this one can’t be added',
    },
    contents: 'SKILL.md',
    copy: 'Copy skill',
    when: 'When to use it',
  },

  models: {
    title: 'Transcription models',
    body: 'Transcription uses models downloaded to this PC. The English model downloads by itself when someone speaks English. You can also download it ahead of time.',
    japanese: {
      name: 'Japanese',
      model: 'Haas-ja-v1.5, speaker separation, language detection',
      size: 'About 510 MB',
    },
    english: {
      name: 'English',
      model: 'Parakeet TDT 0.6B v3',
      size: 'About 714 MB',
    },
    ready: 'Downloaded',
    download: 'Download',
    downloadNamed: (language) => `Download the ${language} model`,
    downloading: 'Downloading',
    stuck: 'Retrying automatically',
    stuckHint:
      'The download has stopped. Check your network and the free space on this PC.',
    progress: (language) => `Download of the ${language} model`,
    failed: 'The download could not be started. Try again.',
  },

  ways: {
    title: 'AI for minutes',
    choose:
      'Choose the AI that usually writes the minutes. You can use another one for any meeting.',
    only: (name) => `${name} writes the minutes.`,
    usual: 'AI to use',
    checking: 'Looking for AI on this PC',
    none: 'No AI is ready on this PC. You can also make minutes with Claude or ChatGPT in the browser.',
    needs: {
      signin: 'Sign-in needed',
      update: 'Update needed',
      model: 'No model set',
    },
    inTerminal: (command) => <>Run {command} in a terminal</>,
    guide: 'See how to set it',
    absent: 'Ready once installed and signed in:',
    set: (model) => `Model set: ${model}`,
    unused: 'The model appears after the next use',
    untold: 'The model could not be read',
    last: (model) => `Last model: ${model}`,
    effort: (effort) => `Effort: ${effort ?? 'not set'}`,
    open: 'View prompts and commands',
    details: 'Prompts and commands',
    writing: 'Write minutes',
    revising: 'Change minutes',
    commands: 'Commands',
    about: {
      writing:
        'The prompt for writing minutes. Dashed parts are filled in with the meeting. Without to-dos from earlier meetings, the lines about "finished" are left out.',
      revising:
        'The prompt for changing minutes or asking about them. Dashed parts are filled in with the meeting and what you typed.',
      commands:
        'The prompt is passed on standard input, or in a temporary file for Grok Build. No AI can work with files or run commands. Claude Code, Codex, and Grok Build use their default model and effort, and Antigravity and OpenCode use the model you set in them. Antigravity and Grok Build also get a settings file that takes their tools away.',
    },
    copyPrompt: 'Copy prompt',
    copyCommand: 'Copy command',
    slots: {
      transcript: 'Meeting name, time, notes, earlier to-dos, and transcript',
      minutes: 'Current minutes (JSON)',
      words: 'What you typed',
      last: { words: 'Your previous request', say: 'The previous answer' },
    },
  },

  calendar: {
    title: 'Google Calendar',
    showing: (account) =>
      account
        ? `Showing today’s events for ${account}`
        : 'Showing today’s events',
    disconnect: 'Disconnect',
    disconnectTitle: 'Disconnect your calendar?',
    disconnectBody:
      'Today’s events will no longer appear. Your recorded meetings stay as they are.',
    disconnectAction: 'Disconnect',
    disconnectFailed: 'Could not disconnect. Try again.',
    expired:
      'Your calendar can no longer be read. Connect it again to see today’s events.',
    body: 'Connect to see today’s meetings under “New meeting”. Recordings get the name of the event, and weekly meetings are linked to the previous one. The app only reads the events in your own calendar and never changes them.',
    waiting: 'Sign in to Google in your browser and allow access.',
    connect: 'Connect Google Calendar',
    reconnect: 'Connect again',
    failed:
      'Could not connect. Check your network and try again. On the Google page, select the box that allows seeing your calendar.',
  },

  plans: {
    untitled: 'Untitled event',
    next: 'Next meeting',
    running: 'Started',
    until: (minutes) => `in ${minutes} min`,
    others: 'Other events',
    today: 'Today’s events',
    failed: (showsOld) =>
      `Your calendar could not be read. ${
        showsOld ? 'These events are from the last time. ' : ''
      }The app keeps trying`,
    empty: 'No more events today',
    open: 'Open meeting',
    openNamed: (name) => `Open ${name}`,
    recordNamed: (name) => `Start recording ${name}`,
  },

  record: {
    title: 'Record a meeting',
    lead: 'Records your voice and the voices you hear from this computer, and turns them into a transcript and minutes. Audio never leaves this computer.',
    consent: 'Get everyone’s consent before you start.',
    spokenLanguage:
      'Meetings in Japanese and English can be transcribed. The app detects which one was spoken.',
    start: 'Start recording',
    startUnplanned: 'Record an unscheduled meeting',
    listFailed:
      'Your meetings could not be loaded, and the app keeps trying. No recordings were deleted. If this keeps happening, close the app and open it again.',
    copyConsent: 'Copy consent request',
    consentRequest: (hasPages) =>
      `Is it OK if I record this meeting to make a transcript? The audio stays on my computer.${
        hasPages
          ? ' The transcript is saved to a web page that only I can see.'
          : ''
      } Let me know if you’d rather I didn’t.`,
    now: 'Recording',
    ended: 'The recording has ended',
    open: 'Open',
    label: 'Recording',
    micSilent:
      'Your voice is not being picked up. Recording continues. Make sure that the microphone is not muted and that this app is allowed to use it.',
    stopFailed: 'The recording did not stop. Try again.',
    sound: {
      me: {
        name: 'Me',
        on: 'Your voice is being picked up',
        off: 'Your voice is not being picked up',
      },
      others: {
        name: 'Others',
        on: 'Other people’s voices are being picked up',
        off: 'Other people’s voices are not being picked up',
      },
    },
    noPlayback: 'You cannot play audio while recording',
    back: 'Back to the recording',
    transcribesLater: 'Transcription starts after the recording ends.',
    stopping: 'Stopping the recording',
    stop: 'Stop recording',
    stopHint: (assistant) =>
      `To write the minutes, the transcript and notes are sent to ${assistant}. Audio is never sent.`,
    stopOnly: 'Stop without minutes',
    stopAndWrite: 'Stop and write minutes',
  },

  notice: {
    start: 'Record this meeting?',
    end: 'The meeting seems to be over',
    startFailed: 'The recording did not start. Try again.',
    stopFailed: 'The recording did not stop. Try again.',
    apps: { zoom: 'Zoom', teams: 'Teams', browser: 'Your browser' },
    usesMic: (app) =>
      `${app} is using the mic. Get everyone’s consent before you start.`,
    stopsSoon: 'The recording will stop soon, and transcription will start.',
    decline: 'Do not record',
    goOn: 'Keep recording',
    stopNow: 'Stop recording',
  },

  accounts: {
    title: 'Artifact Share accounts',
    none: 'Sign in to save transcripts and minutes to pages that only you can see. You can use a different account for each workspace.',
    some: 'You can use a different account for each workspace. With two or more, you choose which workspace each meeting belongs to.',
    signIn: 'Sign in',
    signInOther: 'Sign in to another workspace',
    signedIn: (email) => `Signed in as ${email}`,
    outdated: 'The app was updated, so you need to sign in again.',
    signedOut: 'You are signed out.',
    signedOutHint:
      'Until you sign in, new changes are saved only on this computer.',
    signOut: 'Sign out',
    signOutNamed: (name) => `Sign out of ${name}`,
    signOutTitle: (name) => `Sign out of ${name}?`,
    signOutBody: (email) =>
      `Your meetings stay on this computer and on Artifact Share. New changes are not saved there until you sign in again as ${email}.`,
    signOutAction: 'Sign out',
    signOutFailed: 'Could not sign out. Check your network and try again.',
    signOutDone: (name) => `Signed out of ${name}`,
    signInAgain: 'Sign in again',
    signInAgainNamed: (name) => `Sign in to ${name} again`,
    remove: 'Delete meetings from this computer',
    removeNamed: (name) => `Delete meetings of ${name} from this computer`,
    removeTitle: (name) => `Delete the meetings of ${name} from this computer?`,
    removeBody: (n) =>
      `This deletes the audio, transcripts, notes, and minutes of ${count(n, 'meeting')}. You cannot undo this.`,
    removeUnsaved: (n) =>
      `${count(n, 'meeting has', 'meetings have')} changes that are not saved on Artifact Share.`,
    removeKeeps: 'The pages on Artifact Share stay, and you stay signed in.',
    removeAction: 'Delete from this computer',
    removeFailed:
      'Some meetings could not be deleted. Try again when their transcription is finished.',
    removeDone: (name) => `Deleted the meetings of ${name} from this computer`,
  },

  signIn: {
    label: 'Sign-in to Artifact Share',
    title: 'Continue in your browser',
    asAccount: (email) =>
      `If your browser shows ${email}, go on and sign in. If it shows another account, switch accounts in the browser first.`,
    comeBack: 'Come back to this app when you have signed in.',
    cancelled: 'Sign-in cancelled',
    failed:
      'Could not sign in. Try again. If this keeps happening, check your network.',
    wrongAccount: (actual, name, email) =>
      `You signed in as ${actual}, and stay signed in there. You are not signed in to ${name} yet. Switch to ${email} in your browser, then try again.`,
  },

  save: {
    label: 'Where to save',
    title: (company) => `Save this meeting to ${company}?`,
    body: (email) =>
      `You are signed in as ${email}. If you cancel, you stay signed in.`,
    action: 'Save',
    failed:
      'Could not save to Artifact Share. Check your network and try again.',
    saving: 'Saving',
    open: (
      <>
        Open<Wide> on Artifact Share</Wide>
      </>
    ),
    toArtifactShare: (
      <>
        Save<Wide> to Artifact Share</Wide>
      </>
    ),
    afterSignIn: 'Sign in and save',
    again: 'Save again',
    now: 'Save now',
  },

  pages: {
    auto: (account) =>
      `Save this meeting to Artifact Share${account ? ` (${account})` : ''} automatically`,
    keeps:
      'The saved page is still there. If you no longer need it, delete it on Artifact Share.',
    hint: 'Saves the transcript, notes, and minutes. Only you can see them until you share them. Audio is never sent.',
    editedTitle: 'Your changes in the app were not sent to Artifact Share',
    editedBody:
      'The minutes were also edited on Artifact Share, so that version was kept. To use the version in the app, select “Copy minutes” at the top right and paste it on Artifact Share.',
    popover: 'Saving to Artifact Share',
    state: {
      off: 'Not saved automatically',
      offUnsure: 'Could not confirm that it was saved to Artifact Share',
      offLater: 'New changes are not saved to Artifact Share',
      saved: 'Saved',
      edited: 'Kept the minutes edited on Artifact Share',
      gone: 'Page not found. Not saved automatically',
      chooseCompany: 'Choose a workspace to save',
      signIn: 'Sign in to save automatically',
      signInUnsaved: (company) => `Sign in to ${company} to save`,
      willSave: (company) => `Will be saved to ${company}`,
      notYet: 'Not saved yet',
      retrying: 'Not saved yet. The app keeps trying',
      soon: 'Saving soon',
      saving: 'Saving',
      changesSignIn: 'Sign in to save your changes',
      changesSignInTo: (company) =>
        `Sign in to ${company} to save your changes`,
      changesAfterTranscript: 'Changes are saved after transcription',
      changesUnsaved: 'There are unsaved changes',
      changesRetrying: 'Changes not saved yet. The app keeps trying',
      changesSaving: 'Saving changes',
    },
    ofAccount: (email) =>
      `This page belongs to ${email}. If it does not open, switch accounts in your browser.`,
    belongsTo: (email) =>
      `This meeting belongs to ${email}. It is not saved until you sign in with that account.`,
  },

  company: {
    label: 'Workspace',
    signedOut: 'signed out',
    undecided: 'Until you choose a workspace, this stays on this computer.',
    failed: 'The workspace could not be set. Try again.',
    moveTitle: (to) => `Move this meeting to ${to}?`,
    moveFiles: (from, to) =>
      `The page saved to ${from} is deleted and saved again to ${to}. Its URL changes, and its comments are lost.`,
    moveLinks:
      'The meeting is no longer linked to the previous and next ones, and the to-dos carried over from the previous one are removed from it.',
    moveAction: 'Move',
    moveFailed: (from) =>
      `Could not move the meeting. It still belongs to ${from}. Make sure that you are signed in to ${from} and connected to the network, then try again.`,
  },

  sidebar: {
    skip: 'Skip the list of meetings',
    hasFailed: 'The transcript or minutes of a meeting failed',
    isWorking:
      'A meeting is being transcribed or its minutes are being written',
    newMeeting: 'New meeting',
    filter: 'Filter by workspace',
    allCompanies: 'All workspaces',
    noCompany: 'No workspace',
    noCompanyInRow: 'No workspace',
    hidden:
      'Meetings of other workspaces are hidden, in case you share your screen.',
    empty: 'No meetings in this workspace yet',
    periods: {
      today: 'Today',
      thisWeek: 'This week',
      lastWeek: 'Last week',
      earlier: 'Earlier',
    },
    transcriptFailed: 'Transcription failed',
    minutesFailed: 'Writing minutes failed',
    minutesWaiting: 'Waiting to write minutes',
    replyFailed: 'No reply from the AI',
    replied: 'The AI has replied',
    replying: 'The AI is replying',
    writing: 'Writing minutes',
    transcribing: (percent) => `Transcribing ${percent}%`,
    transcriptWaiting: 'Waiting to transcribe',
  },

  meeting: {
    tabs: { minutes: 'Minutes', transcript: 'Transcript', memo: 'Notes' },
    transcriptShown: 'Showing the transcript',
    backTo: { minutes: 'Back to minutes', memo: 'Back to notes' },
    name: 'Meeting name',
    memoPlaceholder: 'Decisions, or things to check later',
    memoFailed:
      'Your notes could not be saved. Check the free space on this computer.',
    showRequest: 'Show instructions',
    stopWaiting: 'Stop waiting',
    noSpeech:
      'No speech in Japanese or English was found. The recording is still here.',
    recordingSince: (started) =>
      `Since ${started}. Recording continues even if you close the window.`,
    onlyHere: 'Only on this computer',
    alsoThere: (names) => (
      <>
        Also on Artifact Share: {names[0]}
        {names.length > 1 && <> and {names[1]}</>}
      </>
    ),
    redoTitle: 'Transcribe the recording again?',
    redoBody:
      'The new transcript replaces this one when it is ready, and you cannot undo that. Until then, you can stop and go back.',
    redoKeeps: 'Speaker names, your notes, and the minutes stay.',
    redoAction: 'Transcribe again',
    spoken: {
      label: 'Spoken language',
      auto: 'Detect automatically',
      autoHint: 'Also works for meetings that mix Japanese and English.',
      japanese: 'Japanese only',
      english: 'English only',
      download:
        'The first time that you transcribe English, about 710 MB is downloaded.',
    },
    english: {
      label: 'English transcription',
      downloading: 'Downloading data for English',
      downloadingBody:
        'About 710 MB, only this once. You can use other screens in the meantime.',
      readable: 'You can already read the Japanese parts.',
      previousKept: 'The previous transcript is still here.',
      notInMinutes: 'Minutes written now leave out the English parts.',
      join: (parts) => parts.join(' '),
      queuedBody: 'This starts when the current recording ends.',
      percent: (n) => `${n}%`,
      progress: 'Download progress',
      waiting: 'The download of the English data has stopped',
      waitingBody:
        'The app keeps trying. You can still record. If this keeps happening, check your network and the free space on this computer.',
      reading: 'Transcribing the English parts',
      readingBody:
        'They are added to the transcript when this is finished. You can use other screens in the meantime.',
      queued: 'The English parts are transcribed next',
      failed: 'The English parts could not be transcribed',
      failedBody: (hasPrevious) =>
        `The recording ${
          hasPrevious ? 'and the previous transcript are' : 'is'
        } still here. Closing other apps can help.`,
    },
    remove: 'Delete',
    removeTitle: (title) => `Delete “${title}”?`,
    removeBody:
      'This deletes the audio, transcript, notes, and minutes from this computer. You cannot undo this.',
    removeKeeps: 'What you saved to Artifact Share stays.',
    removeAction: 'Delete',
    removeFailed: 'Could not delete the meeting. Try again.',
    saveFailed:
      'Your changes could not be saved. Check the free space on this computer.',
    transcriptUnreadable:
      'The transcript could not be loaded. Close the app and open it again.',
    minutesUnreadable:
      'The minutes could not be loaded. Close the app and open it again.',
    copyMinutes: 'Copy minutes',
    copyTranscript: 'Copy transcript',
    voices: 'Speaker names',
    voiceName: (voice) => `Name of ${voice}`,
  },

  player: {
    label: 'Audio',
    failed:
      'The audio could not be played. You can still read the transcript. If it keeps failing, close the app and open it again.',
    retry: 'Try again',
    pause: 'Pause',
    play: 'Play audio',
    position: 'Playback position',
    space: 'Space',
    back: (seconds) => `Back ${seconds} seconds`,
    forward: (seconds) => `Forward ${seconds} seconds`,
    speakers: 'Speakers',
    speedIs: (speed) => `Playback speed: ${speed}x`,
    times: (speed) => `${speed}x`,
    onlyHere: 'Audio stays on this computer',
    playFrom: (time) => `Play from ${time}`,
  },

  transcribing: {
    label: 'Transcription progress',
    takeBack: 'Restore previous transcript',
    takeBackFailed: 'The previous transcript could not be restored. Try again.',
    redoing: 'Transcribing again. These minutes stay as they are.',
    failedBody: (hasPrevious, waitsForRecording) =>
      `Transcription failed. The recording ${
        hasPrevious ? 'and the previous transcript are' : 'is'
      } still here.${
        waitsForRecording
          ? ' You can try again when the current recording ends.'
          : ''
      }`,
    failedAgain: 'If it keeps failing, try closing other apps.',
    details: 'Details',
    kept: 'The recording of this meeting is saved.',
    goesOn:
      'Transcription continues while you use other screens. If you quit the app, it picks up where it left off the next time you open it.',
    startsAfter: {
      recording: 'Transcription starts when the current recording ends.',
      meeting: 'Transcription starts when the meeting before it is finished.',
      setup: 'Transcription starts when its setup is finished.',
    },
    resumesAfter: {
      recording:
        'When the current recording ends, transcription picks up where it left off.',
      meeting:
        'When the meeting before it is finished, transcription picks up where it left off.',
      setup:
        'When its setup is finished, transcription picks up where it left off.',
    },
    thenMinutes: (assistant) => `Then write minutes with ${assistant}`,
    thenMinutesHint: 'Sends the transcript and notes. Audio is never sent.',
    change: 'Use another AI',
    changeTo: (assistant) => `Use ${assistant} instead`,
    retry: 'Transcribe again',
    startFailed: 'Transcription did not start. Try again.',
    failed: 'Transcription failed',
    running: 'Transcribing',
    waiting: 'Waiting to transcribe',
    recordNext: 'Record next meeting',
    remaining: {
      unknown: 'Working out the time left',
      soon: 'Almost done',
      minutes: (n) => `About ${n} min left`,
    },
  },

  previous: {
    earlier: 'Previous',
    later: 'Next',
    is: (which, meeting) => (
      <>
        <span className="mr-1">{which}:</span>
        {meeting}
      </>
    ),
    sameCompany: (company) =>
      `Set to ${company}, the workspace of the previous meeting.`,
    failed: 'The previous meeting could not be changed. Try again.',
    change: 'Change',
    changeLabel: 'Change previous meeting',
    choose: 'Choose previous meeting',
    search: 'Search previous meetings',
    searchHint: 'Search by name or date',
    body: 'Carries over open to-dos and suggests speaker names.',
    list: 'Previous meetings',
    noMatch: 'No matching meetings',
    untitled: 'Untitled meeting',
    chosen: 'Selected',
    none: 'No previous meeting',
    openTodos: 'Open to-dos from earlier meetings',
    todoFacts: (who, due, since) =>
      `Owner: ${who}, due: ${due}${since ? `, ${since}` : ''}`,
  },

  share: {
    label: 'Sharing',
    with: 'Share with',
    problems: {
      'not-allowed':
        'You cannot share with this project right now. Choose another one, or add it again with “Add project”.',
      gone: 'Page not found. Save it again to share it.',
      share: 'Could not share. Check your network and try again.',
      'take-back': 'Could not stop sharing. Check your network and try again.',
      browser: 'Your browser did not open. Try again.',
    },
    withMinutes: 'the minutes, transcript, and notes',
    withoutMinutes: 'the transcript and notes',
    elsewhere:
      'The sharing was changed on Artifact Share, so you cannot change it here.',
    sharedThere: 'Shared on Artifact Share',
    openPage: 'Open page to check',
    unknown: 'Could not check who this is shared with',
    checking: 'Checking who this is shared with',
    checkAgain: 'Check again',
    add: 'Add project',
    addHint:
      'Only you can see this. In your browser, add the projects that this app may share with. You do this once for each project.',
    more: 'Add project (opens your browser)',
    cannotPost: 'you cannot post here',
    readers: (isWorkspace, hasGuests) =>
      isWorkspace
        ? `everyone at your company${hasGuests ? ' and project members outside it' : ''}`
        : `project members${hasGuests ? ' (including people outside your company)' : ''}`,
    sharing: 'Sharing',
    onlyYou: 'Only you can see this now',
    before: (readers, what, isSynced) => (
      <>
        Not shared yet. Once you share, {readers} can see {what}
        {isSynced && '. Later changes are added automatically'}.
      </>
    ),
    notify: (channel) => `Post to #${channel} on Slack`,
    action: (project) => (
      <>
        <span className="-mr-1 shrink-0 whitespace-pre">Share with </span>
        {project}
      </>
    ),
    withNow: 'Shared with',
    sharedWith: (project) => project,
    takeBack: 'Stop sharing',
    takingBack: 'Stopping',
    after: (readers, what, isSynced) => (
      <>
        <span className="inline-block first-letter:uppercase">{readers}</span>{' '}
        can see {what}
        {isSynced && '. Changes are added automatically'}. If you stop sharing,
        only you can see this again. Slack posts stay, and people may already
        have read it.
      </>
    ),
  },

  write: {
    title: 'Write minutes',
    lead: 'Summarizes the meeting into decisions, to-dos, and discussion.',
    inBrowser: (place) =>
      `Saves the transcript and notes to ${place} as files that only you can see, and has the AI in your browser write the minutes. They appear here when they are ready.`,
    inApp: (assistant) => `Sends the transcript and notes to ${assistant}.`,
    noAudio: 'Audio is never sent.',
    companyPlace: (company) => `Artifact Share (${company})`,
    with: (assistant) => `Write with ${assistant}`,
    withInBrowser: (assistant) => `Write with ${assistant} in the browser`,
    withBrowser: 'Use an AI in the browser',
    withinApp: 'Write in the app',
    otherwise: 'Use another AI',
    startFailed: 'Writing did not start. Try again.',
    syncs: 'Your edits are also saved to the page on Artifact Share.',
    savesPrivately:
      'On Artifact Share, this is saved as a file that only you can see. You choose there who to share it with.',
    redoLater: 'You can rewrite the minutes when transcription is finished.',
    redo: (assistant) => `Rewrite with ${assistant}`,
    redoOtherwise: 'Rewrite with another AI',
    redoTitle: 'Rewrite the minutes?',
    redoBody: (assistant) =>
      `Your edits to these minutes are lost, and new minutes by ${assistant} replace them. You cannot undo this.`,
    redoAction: 'Rewrite',
    label: 'Writing minutes',
    next: (assistant) => `${assistant} writes these minutes next`,
    startsAfter: (title) =>
      `This starts when the minutes of the previous meeting, “${title}”, are ready. You can use other screens meanwhile.`,
    startsAfterEnglish:
      'This starts when the English parts are transcribed. You can use other screens meanwhile.',
    writing: (assistant) => `${assistant} is writing the minutes`,
    writingHint:
      'This can take a few minutes for a long meeting. You can use other screens in the meantime.',
    failed: (assistant) =>
      `${assistant} could not write the minutes. The recording and transcript are still here. Check that ${assistant} works as usual (sign-in, usage limit).`,
    offline:
      'Could not reach Artifact Share. Check your network. The app keeps trying.',
    late: (assistant) =>
      `The minutes have not arrived yet. Look at ${assistant} to see whether you sent the instructions and whether it has stopped.`,
    showsHere:
      'The minutes appear here when they are ready. You can use other screens meanwhile.',
    receiving: 'Receiving minutes',
    waitingFor: (assistant) => `Waiting for ${assistant} to write the minutes`,
    reading: 'Reading minutes',
    unreadable: 'The minutes could not be read',
    unreadableBody:
      'They were not written in the requested form. Paste the instructions for a rewrite into the same chat and send them, and the minutes appear here.',
    copyRewrite: 'Copy rewrite instructions',
    openThere: 'Open on Artifact Share',
    copyRequest: 'Copy instructions',
    back: 'Back to meeting',
    send: (assistant) => `Send the instructions in ${assistant}`,
    paste: (assistant) => `Paste the instructions into ${assistant}`,
    sendBody: (assistant) =>
      `${assistant} is open in your browser, with the instructions filled in. Send them, and ${assistant} writes the minutes.`,
    pasteBody: (assistant) =>
      `Your browser did not open. Copy the instructions, paste them into ${assistant}, and send them.`,
    firstTime: (assistant) =>
      `The first time, add Artifact Share as a connector in the settings of ${assistant}.`,
    openAgain: (assistant) => `Open ${assistant} again`,
    emptyField: 'If the field is empty, copy the instructions and paste them.',
  },

  minutes: {
    overview: 'Summary',
    none: 'None',
    decisions: 'Decisions',
    decision: (n) => `Decision ${n}`,
    decisionPlaceholder: 'Enter a decision',
    addDecision: 'Add decision',
    decisionRemoved: 'Decision deleted',
    todos: 'To-dos',
    todo: (n) => `To-do ${n}`,
    todoPlaceholder: 'Enter a to-do',
    addTodo: 'Add to-do',
    todoRemoved: 'To-do deleted',
    what: 'To-do',
    who: 'Owner',
    due: 'Due',
    tools: 'Time and actions',
    finish: (n) => `Mark to-do ${n} as done`,
    finished: 'Done',
    topics: 'Discussion',
    topic: (n) => `Topic ${n}`,
    topicPlaceholder: 'Enter a topic',
    addTopic: 'Add topic',
    topicRemoved: 'Topic deleted',
    point: (topic, n) => `Topic ${topic}, line ${n}`,
    pointPlaceholder: 'Enter a point',
    addPoint: 'Add point',
    pointRemoved: 'Point deleted',
    unsure: (n) =>
      `The AI was not sure in ${count(n, 'place')}. Select a time to check the audio.`,
    goThrough: 'Review',
    confirm: 'Mark as confirmed',
    confirmHint: 'Remove the “unconfirmed” mark',
    remove: 'Delete',
    removeNamed: (name) => `Delete ${name}`,
    enter: (label) =>
      label === 'Due' ? 'Enter a due date' : `Enter an ${label.toLowerCase()}`,
    pickDate: 'Pick a date',
    dueDays: { today: 'Today', tomorrow: 'Tomorrow', monday: 'Next Monday' },
  },

  questions: {
    label: 'Questions from the AI',
    count: (n) => `The AI has ${count(n, 'question')} for you`,
    laterHint:
      'Until you answer, shared pages and copies are marked “(unconfirmed)” there.',
    resume: 'Answer questions',
    over: 'All questions are answered, and the minutes are updated.',
    takeBack: 'Undo last answer',
    left: (n) => `${count(n, 'question')} left`,
    showPlace: 'Show in minutes',
    askElse: 'Ask something else',
    listen: 'Listen to this part',
    examples: { who: 'Example: Alex', due: 'Example: next Wednesday' },
    rightAnswer: 'Correct answer',
    instead: (was) => `Words to use instead of “${was}”`,
    answer: 'Answer',
    back: 'Back to choices',
    result: 'Result: ',
    keep: 'Keep as is',
    own: 'Type an answer',
    later: 'Later',
  },

  revise: {
    label: 'Instructions for the AI',
    writing: (assistant) => `${assistant} is replying`,
    late: 'Still working. You can open other meetings while you wait.',
    hint: 'This can take a minute or two. You can open other meetings in the meantime.',
    asked: (words) => `You asked: ${words}`,
    failed: (assistant) =>
      `No reply came, and the minutes have not changed. Send your request again. If this keeps happening, check that ${assistant} works as usual (sign-in, usage limit).`,
    sendElsewhere: 'Send to another AI',
    sendTo: (assistant) => `Send to ${assistant}`,
    closeReply: 'Close reply',
    unchanged: 'The minutes have not changed',
    removed: (texts) =>
      `Removed from the minutes: ${texts.map((text) => `“${text}”`).join(', ')}.`,
    undoLast: 'Undo previous change',
    showChanges: 'Review changes',
    field: 'What to change or ask',
    placeholder: 'Ask a question or say what to change',
    send: 'Send',
    sends: (assistant) =>
      `Also sends the transcript, notes, and minutes to ${assistant}. Audio is never sent.`,
    examples: ' Example: “Make the summary shorter” or “When is the release?”',
  },
}
