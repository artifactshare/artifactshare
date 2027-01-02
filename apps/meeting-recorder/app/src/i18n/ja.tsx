import type { ReactNode } from 'react'

import { Wide } from './wide.tsx'

export const ja = {
  common: {
    cancel: 'キャンセル',
    close: '閉じる',
    closeNotice: '通知を閉じる',
    meetings: '会議',
    choose: '選んでください',
    preparing: '準備しています',
    undo: '元に戻す',
    stop: '中止する',
    copied: 'コピーしました',
    copyFailed: 'コピーできません',
    list: (items: string[]) => items.join('、'),
    all: (names: string[]) => names.join('、'),
    sentences: (parts: string[]) => parts.join(''),
    withNote: (text: string, note: string) => `${text}（${note}）`,
  },

  setup: {
    title: 'はじめに',
    mic: 'マイクの確認',
    transcription: '文字起こしの準備',
    done: '完了しました',
    downloadStuck:
      'ダウンロードが止まったため、自動でやり直しています。このまま録音はできます。続くときは、ネットワークと PC の空き容量を確認してください',
    downloading: '約 510 MB をダウンロードしています。終わる前でも録音できます',
    progress: 'ダウンロードの進み具合',
    calls:
      'このアプリを開いておくと、Zoom、Teams、ブラウザの会議が始まったときに、録音するかを確認します。会議が終わると、録音は自動で止まります。',
    trying:
      '確認しています。マイクや録音の許可を求められたら、許可してください',
    tryMic: 'マイクの音が入るかを確認します。ここで試した音声は保存しません',
    check: '確認する',
    checking: '確認中',
    heard: 'マイクの音が入りました',
    silent:
      'マイクの音が入りませんでした。マイクがミュートになっていないか、このアプリにマイクが許可されているかを確認して、もう一度「確認する」を押してください',
    failed:
      'マイクを使えませんでした。マイクがつながっているか、このアプリにマイクが許可されているかを確認して、もう一度「確認する」を押してください',
    openMicSettings: 'マイクの設定を開く',
    settingsFailed:
      '設定を開けませんでした。PC の設定で「マイク」を検索すると、許可を確認できます',
    startFailed:
      '録音を始められませんでした。マイクがつながっているか、このアプリにマイクが許可されているかを確認して、もう一度お試しください',
  },

  update: {
    section: 'アプリの更新',
    version: (version: string) => `バージョン ${version}`,
    check: '更新を確認',
    checking: '確認中',
    checkingBody: '新しいバージョンがあるか確認しています',
    downloading: 'ダウンロード中',
    downloadingBody:
      '新しいバージョンをダウンロードしています。終わると、ここから更新できます',
    latest: '最新のバージョンです',
    waiting:
      '新しいバージョンの準備ができました。文字起こしや議事録の作成が終わると、ここから更新できます',
    checkFailed:
      '新しいバージョンの確認やダウンロードができませんでした。今のバージョンはそのまま使えます。ネットワークを確認して、もう一度お試しください',
    afterRecording: '録音が終わってから、「設定」で更新を確認できます',
    title: '新しいバージョンがあります',
    action: '更新する',
    updating: '更新しています',
    body: '更新すると、アプリがいったん閉じて、もう一度開きます。録音した会議はそのまま残ります',
    failed:
      '更新できませんでした。今のバージョンはそのまま使えます。時間をおいて、もう一度お試しください',
  },

  offer: {
    later: '今はしない',
    laterHint: 'あとで「設定」からもできます',
  },

  settings: {
    title: '設定',
    tabs: {
      general: '一般',
      speech: '文字起こし',
      links: '連携',
      ai: 'AI',
    },
    language: '表示言語 / Language',
    languageHint:
      '画面と、これから作る議事録の言語です。すでに作った議事録は変わりません。',
    languageFailed: '表示言語を変更できませんでした。もう一度お試しください',
  },

  skill: {
    title: 'AI エージェントで会議の内容を使う',
    remove: '使えないようにする',
    install: '使えるようにする',
    installed: (agents: string) =>
      `${agents} で「今日の会議で決まったことは？」のように聞けます`,
    body: (agents: string) =>
      `${agents} に、会議の記録を探して読むためのスキルを追加します。読み取った文字起こしと議事録は、各 AI サービスに送られます。音声は送られません。`,
    failed:
      '設定を変更できませんでした。Mac では、アプリを「アプリケーション」フォルダに入れてから、もう一度お試しください',
    open: 'スキルの中身を見る',
    details: 'スキルの中身',
    about:
      'AI エージェントに、会議の記録の探し方と読み方を教えるファイルです。読み取った文字起こしと議事録は、各 AI サービスに送られます。音声は送られません。ファイルはアプリが自動で更新するため、編集しても元に戻ります。',
    places: '保存先',
    holds: {
      nothing: '未追加',
      ours: '追加済み',
      other: '同じ名前の別のスキルがあるため、追加できません',
    },
    contents: 'SKILL.md',
    copy: 'スキルをコピー',
    when: '使う場面',
  },

  models: {
    title: '文字起こしのモデル',
    body: '文字起こしは、この PC にダウンロードしたモデルで行います。英語のモデルは、英語の発言があると自動でダウンロードされます。先にダウンロードしておくこともできます。',
    japanese: {
      name: '日本語',
      model: 'Haas-ja-v1.5、話者分離、言語の判別',
      size: '約 510 MB',
    },
    english: {
      name: '英語',
      model: 'Parakeet TDT 0.6B v3',
      size: '約 714 MB',
    },
    ready: 'ダウンロード済み',
    download: 'ダウンロード',
    downloadNamed: (language: string) => `${language}のモデルをダウンロード`,
    downloading: 'ダウンロード中',
    stuck: '自動で再試行します',
    stuckHint:
      'ダウンロードが止まっています。ネットワークと PC の空き容量を確認してください。',
    progress: (language: string) => `${language}のモデルのダウンロード`,
    failed: 'ダウンロードを始められませんでした。もう一度お試しください',
  },

  ways: {
    title: '議事録を作る AI',
    choose:
      '議事録の作成にふだん使う AI を選びます。会議ごとに、別の AI でも作れます。',
    only: (name: string) => `${name} で議事録を作ります。`,
    usual: 'ふだん使う AI',
    checking: 'この PC の AI を確認しています',
    none: 'この PC には、すぐに使える AI がありません。議事録は、ブラウザの Claude か ChatGPT でも作れます。',
    needs: {
      signin: 'ログインが必要です',
      update: 'アップデートが必要です',
      model: 'モデルの設定が必要です',
    },
    inTerminal: (command: ReactNode) => <>ターミナルで {command} を実行</>,
    guide: '設定方法を見る',
    absent: 'インストールしてログインすると使える AI:',
    set: (model: string) => `設定中のモデル: ${model}`,
    unused: '次に使うと、モデルが表示されます',
    untold: 'モデル名を読み取れませんでした',
    last: (model: string) => `前回のモデル: ${model}`,
    effort: (effort?: string) => `effort: ${effort ?? '指定なし'}`,
    open: 'プロンプトとコマンドを見る',
    details: 'プロンプトとコマンド',
    writing: '議事録の作成',
    revising: '議事録の修正',
    commands: 'コマンド',
    about: {
      writing:
        '議事録を作るときに送るプロンプトです。点線の部分には、会議の内容が入ります。前回までのやることがない会議では、"finished" の説明を省きます。',
      revising:
        '議事録の修正を指示したときや、質問したときに送るプロンプトです。点線の部分には、会議の内容や入力した指示が入ります。',
      commands:
        'プロンプトは標準入力で渡します。ただし、Grok Build には一時ファイルで渡します。どの AI でも、ファイル操作やコマンドの実行はできないようにしています。Claude Code、Codex、Grok Build では標準のモデルと effort を、Antigravity と OpenCode では設定してあるモデルを使います。Antigravity と Grok Build には、ツールを無効にする設定ファイルも渡します。',
    },
    copyPrompt: 'プロンプトをコピー',
    copyCommand: 'コマンドをコピー',
    slots: {
      transcript: '会議名、日時、メモ、前回までのやること、文字起こし',
      minutes: '現在の議事録（JSON）',
      words: '入力した指示',
      last: { words: '1 つ前の指示', say: '1 つ前の回答' },
    },
  },

  calendar: {
    title: 'Google カレンダー',
    showing: (account: string | null) =>
      account
        ? `${account} の今日の予定を表示しています`
        : '今日の予定を表示しています',
    disconnect: '接続を解除',
    disconnectTitle: 'カレンダーとの接続を解除しますか？',
    disconnectBody:
      '今日の予定が表示されなくなります。録音した会議はそのまま残ります。',
    disconnectAction: '解除する',
    disconnectFailed: '解除できませんでした。もう一度お試しください',
    expired:
      'カレンダーを読み込めなくなりました。もう一度つなぐと、今日の予定がまた表示されます',
    body: 'つなぐと、今日の会議が「新しい会議」に並びます。録音に予定の名前が付き、毎週の会議なら前回とつながります。自分のカレンダーの予定を読み取るだけで、変更はしません。',
    waiting: 'ブラウザで Google にログインして、許可してください',
    connect: 'Google カレンダーにつなぐ',
    reconnect: 'もう一度つなぐ',
    failed:
      'つなげませんでした。ネットワークを確認して、もう一度お試しください。Google の画面では、カレンダーを見る許可にチェックを入れてください',
  },

  plans: {
    untitled: '名前のない予定',
    next: '次の会議',
    running: '始まっています',
    until: (minutes: number) => `あと ${minutes} 分`,
    others: 'ほかの予定',
    today: '今日の予定',
    failed: (showsOld: boolean) =>
      `カレンダーを読み込めませんでした。${
        showsOld ? '前回読み込んだ予定を表示しています。' : ''
      }自動でやり直します`,
    empty: '今日の残りの予定はありません',
    open: '会議を開く',
    openNamed: (name: string) => `${name}を開く`,
    recordNamed: (name: string) => `${name}の録音を始める`,
  },

  record: {
    title: '会議を録音する',
    lead: '自分の声と、この PC から聞こえる相手の声を録音して、文字起こしと議事録にします。音声はこの PC の外に送りません。',
    consent: '始める前に、参加者の同意を取ってください。',
    spokenLanguage:
      '日本語と英語の会議を文字起こしできます。言語は自動で判別します。',
    start: '録音を始める',
    startUnplanned: '予定にない会議を録音する',
    listFailed:
      '会議の一覧を読み込めませんでした。録音は残っています。自動でやり直しています。続くときは、アプリを開き直してください',
    copyConsent: '同意のお願いをコピー',
    consentRequest: (hasPages: boolean) =>
      `この会議を録音して、文字起こしを作成してもよろしいでしょうか。音声は私の PC の中だけに保存します。${
        hasPages
          ? '文字起こしは、私だけが見られる Web ページに保存します。'
          : ''
      }差し支えがあればお知らせください。`,
    now: '録音中',
    ended: '録音が終わりました',
    open: '開く',
    label: '録音',
    micSilent:
      '自分の声が入っていません。録音は続いています。マイクがミュートになっていないか、このアプリにマイクが許可されているかを確認してください',
    stopFailed: '録音を終えられませんでした。もう一度押してください',
    sound: {
      me: {
        name: '自分',
        on: '自分の声が入っています',
        off: '自分の声は入っていません',
      },
      others: {
        name: '相手',
        on: '相手の声が入っています',
        off: '相手の声は入っていません',
      },
    },
    noPlayback: '録音中は音声を再生できません',
    back: '録音中の会議に戻る',
    transcribesLater: '文字起こしは、録音を終えたあとに始めます',
    stopping: '録音を終了中',
    stop: '録音を終える',
    stopHint: (assistant: string) =>
      `議事録を作るとき、${assistant} に文字起こしとメモを送ります。音声は送りません`,
    stopOnly: '議事録なしで終える',
    stopAndWrite: '終えて議事録を作る',
  },

  notice: {
    start: '会議を録音しますか？',
    end: '会議が終わったようです',
    startFailed: '録音を始められませんでした。もう一度お試しください',
    stopFailed: '録音を止められませんでした。もう一度お試しください',
    apps: { zoom: 'Zoom ', teams: 'Teams ', browser: 'ブラウザ' },
    usesMic: (app: string) =>
      `${app}がマイクを使っています。参加者の同意を取ってから始めてください`,
    stopsSoon: 'まもなく録音を止めて、文字起こしを始めます',
    decline: '録音しない',
    goOn: '録音を続ける',
    stopNow: '今すぐ止める',
  },

  accounts: {
    title: 'Artifact Share のアカウント',
    none: 'ログインすると、文字起こしと議事録を、自分だけが見られるページに保存できます。ワークスペースごとに別のアカウントを使えます。',
    some: 'ワークスペースごとに別のアカウントを使えます。2 つ以上あるときは、会議ごとに、どのワークスペースのものかを選びます。',
    signIn: 'ログイン',
    signInOther: '別のワークスペースにログイン',
    signedIn: (email: string) => `${email} でログインしました`,
    outdated: 'アプリを更新したため、もう一度ログインが必要です。',
    signedOut: 'ログアウトしています。',
    signedOutHint: 'ログインするまで、新しい変更はこの PC にだけ保存されます',
    signOut: 'ログアウト',
    signOutNamed: (name: string) => `${name} からログアウト`,
    signOutTitle: (name: string) => `${name} からログアウトしますか？`,
    signOutBody: (email: string) =>
      `会議は、この PC にも Artifact Share にも残ります。${email} でログインし直すまで、新しい変更は Artifact Share に保存しません。`,
    signOutAction: 'ログアウトする',
    signOutFailed:
      'ログアウトできませんでした。ネットワークを確認して、もう一度お試しください',
    signOutDone: (name: string) => `${name} からログアウトしました`,
    signInAgain: 'ログインし直す',
    signInAgainNamed: (name: string) => `${name} にログインし直す`,
    remove: 'この PC の会議を削除',
    removeNamed: (name: string) => `この PC にある ${name} の会議を削除`,
    removeTitle: (name: string) =>
      `${name} の会議を、この PC から削除しますか？`,
    removeBody: (count: number) =>
      `会議 ${count} 件の音声、文字起こし、メモ、議事録を削除します。元に戻せません。`,
    removeUnsaved: (count: number) =>
      `うち ${count} 件は、最新の内容を Artifact Share に保存していません。`,
    removeKeeps: 'Artifact Share のページは残ります。ログインもそのままです。',
    removeAction: 'この PC から削除する',
    removeFailed:
      '一部の会議を削除できませんでした。文字起こしが終わってから、もう一度お試しください',
    removeDone: (name: string) => `${name} の会議を、この PC から削除しました`,
  },

  signIn: {
    label: 'Artifact Share へのログイン',
    title: 'ブラウザでログインしてください',
    asAccount: (email: string) =>
      `ブラウザに ${email} と表示されていれば、そのままログインしてください。別のアカウントのときは、ブラウザでアカウントを切り替えてください`,
    comeBack: 'ログインが終わったら、このアプリに戻ってください',
    cancelled: 'ログインをキャンセルしました',
    failed:
      'ログインできませんでした。もう一度お試しください。問題が続くときは、ネットワークを確認してください',
    wrongAccount: (
      actual: string,
      name: string | undefined,
      email: string | undefined,
    ) =>
      `ログインしたのは ${actual} でした（こちらのログインもそのままです）。${name} にはログインできていません。ブラウザで ${email} に切り替えてから、もう一度お試しください`,
  },

  save: {
    label: '保存先の確認',
    title: (company: string) => `この会議を ${company} に保存しますか？`,
    body: (email: string) =>
      `${email} でログインしています。キャンセルしても、ログインはそのままです`,
    action: '保存する',
    failed:
      'Artifact Share に保存できませんでした。ネットワークを確認して、もう一度お試しください',
    saving: '保存しています',
    open: (
      <>
        <Wide>Artifact Share で</Wide>開く
      </>
    ),
    toArtifactShare: (
      <>
        <Wide>Artifact Share に</Wide>保存
      </>
    ),
    afterSignIn: 'ログインして保存',
    again: 'もう一度保存',
    now: '今すぐ保存',
  },

  pages: {
    auto: (account: string | undefined) =>
      `この会議を ${account ? `${account} の ` : ''}Artifact Share に自動で保存する`,
    keeps:
      '保存したページは残っています。不要なときは、Artifact Share で削除してください',
    hint: '文字起こし、メモ、議事録を保存します。共有するまで、見られるのは自分だけです。音声は送りません',
    editedTitle: 'アプリでの変更は、Artifact Share に送っていません',
    editedBody:
      'Artifact Share でも議事録が直されていたので、Artifact Share の内容を残しました。アプリの内容を使うときは、右上の「議事録をコピー」を押して、Artifact Share に貼り付けてください',
    popover: 'Artifact Share への保存',
    state: {
      off: '自動では保存しません',
      offUnsure: 'Artifact Share に保存できたか確認できていません',
      offLater: '今後の変更は Artifact Share に保存しません',
      saved: '保存済み',
      edited: 'Artifact Share で直した議事録を残しています',
      gone: 'ページが見つかりません。自動では保存しません',
      chooseCompany: 'ワークスペースを選ぶと保存します',
      signIn: 'ログインすると、自動で保存します',
      signInUnsaved: (company: string) =>
        `ログインが必要です（${company}、未保存）`,
      willSave: (company: string) => `${company} に自動で保存します`,
      notYet: 'まだ保存していません',
      retrying: 'まだ保存できていません。自動でやり直します',
      soon: 'まもなく保存します',
      saving: '保存しています',
      changesSignIn: '未保存の変更があります。ログインが必要です',
      changesSignInTo: (company: string) =>
        `ログインが必要です（${company}、未保存の変更あり）`,
      changesAfterTranscript: '変更は文字起こしのあとに保存します',
      changesUnsaved: '保存していない変更があります',
      changesRetrying: '最新の変更をまだ保存できていません。自動でやり直します',
      changesSaving: '変更を保存しています',
    },
    ofAccount: (email: string) =>
      `${email} のページです。開けないときは、ブラウザのアカウントを切り替えてください`,
    belongsTo: (email: string) =>
      `この会議は ${email} のものです。このアカウントでログインするまで、保存しません`,
  },

  company: {
    label: 'ワークスペース',
    signedOut: 'ログアウト中',
    undecided: 'ワークスペースが決まるまで、この PC の中だけに保存します',
    failed: 'ワークスペースを設定できませんでした。もう一度お試しください',
    moveTitle: (to: string) => `この会議を ${to} に移しますか？`,
    moveFiles: (from: string, to: string) =>
      `${from} に保存したページは削除し、${to} に保存し直します。ページの URL は変わり、付いていたコメントは消えます。`,
    moveLinks:
      '前回・次回の会議とのつながりがなくなり、前回から引き継いだ「やること」も、この会議から消えます。',
    moveAction: '移す',
    moveFailed: (from: string) =>
      `移せませんでした。会議は ${from} のままです。${from} にログインしているか、ネットワークにつながっているかを確認して、もう一度お試しください`,
  },

  sidebar: {
    skip: '会議の一覧を飛ばす',
    hasFailed: '文字起こしや議事録の作成ができなかった会議があります',
    isWorking: '文字起こし中、または議事録を作成中の会議があります',
    newMeeting: '新しい会議',
    filter: 'ワークスペースで絞り込む',
    allCompanies: 'すべてのワークスペース',
    noCompany: 'ワークスペース未設定',
    noCompanyInRow: '未設定',
    hidden:
      '画面共有で見えないように、ほかのワークスペースの会議を隠しています',
    empty: 'このワークスペースの会議はまだありません',
    periods: {
      today: '今日',
      thisWeek: '今週',
      lastWeek: '先週',
      earlier: 'それより前',
    },
    transcriptFailed: '文字起こしできませんでした',
    minutesFailed: '議事録を作れませんでした',
    minutesWaiting: '議事録の順番待ち',
    replyFailed: 'AI の返事を受け取れませんでした',
    replied: 'AI の返事があります',
    replying: 'AI が返事を書いています',
    writing: '議事録を作成中',
    transcribing: (percent: number) => `文字起こし中 ${percent}%`,
    transcriptWaiting: '文字起こしの順番待ち',
  },

  meeting: {
    tabs: { minutes: '議事録', transcript: '文字起こし', memo: 'メモ' },
    transcriptShown: '文字起こしを表示しています',
    backTo: { minutes: '議事録に戻る', memo: 'メモに戻る' },
    name: '会議の名前',
    memoPlaceholder: '決まったことや、あとで確認したいこと',
    memoFailed: 'メモを保存できませんでした。PC の空き容量を確認してください',
    showRequest: '指示を見る',
    stopWaiting: '待つのをやめる',
    noSpeech:
      '日本語か英語の話し声を聞き取れませんでした。録音は残っています。',
    recordingSince: (started: string) =>
      `${started} から。ウィンドウを閉じても録音は続きます`,
    onlyHere: 'この PC だけにあります',
    alsoThere: (names: ReactNode[]) => (
      <>
        {names[0]}
        {names.length > 1 && <>と{names[1]}</>}は Artifact Share にもあります
      </>
    ),
    redoTitle: 'この録音の文字起こしをやり直しますか？',
    redoBody:
      '完了すると今の文字起こしは上書きされ、元に戻せません。途中で中止すれば元に戻せます。',
    redoKeeps: '相手の名前、メモ、議事録は残ります。',
    redoAction: '文字起こしをやり直す',
    spoken: {
      label: '会議の言語',
      auto: '自動判別',
      autoHint: '日本語と英語が混ざった会議もそのまま文字起こしできます',
      japanese: '日本語のみ',
      english: '英語のみ',
      download:
        '英語を初めて文字起こしするときは、約 710 MB のデータをダウンロードします。',
    },
    english: {
      label: '英語の文字起こし',
      downloading: '英語用のデータをダウンロードしています',
      downloadingBody:
        '初回だけ必要なデータです（約 710 MB）。ほかの画面に移っても続きます',
      readable: '日本語の部分はすでに読めます',
      previousKept: '前の文字起こしは残っています',
      notInMinutes: 'いま議事録を作ると、英語の部分は含まれません',
      join: (parts: string[]) => parts.join('。'),
      queuedBody: '今の録音が終わったら始めます',
      percent: (n: number) => `${n}%`,
      progress: 'ダウンロードの進み具合',
      waiting: '英語用のデータのダウンロードが止まっています',
      waitingBody:
        '自動でやり直しています。録音はそのまま続けられます。続くときは、ネットワークと PC の空き容量を確認してください',
      reading: '英語の部分を文字起こししています',
      readingBody:
        '終わると、文字起こしに自動で追加されます。ほかの画面に移っても続きます',
      queued: '英語の部分はこのあと文字起こしします',
      failed: '英語の部分を文字起こしできませんでした',
      failedBody: (hasPrevious: boolean) =>
        `録音${
          hasPrevious ? 'と前の文字起こし' : ''
        }は残っています。ほかのアプリを閉じてからやり直すと、うまくいくことがあります`,
    },
    remove: '削除',
    removeTitle: (title: string) => `「${title}」を削除しますか？`,
    removeBody:
      '音声、文字起こし、メモ、議事録をこの PC から削除します。元に戻せません。',
    removeKeeps: 'Artifact Share に保存したものは残ります。',
    removeAction: '削除する',
    removeFailed: '削除できませんでした。もう一度お試しください',
    saveFailed:
      '直した内容を保存できませんでした。PC の空き容量を確認してください',
    transcriptUnreadable:
      '文字起こしを読み込めませんでした。アプリを開き直してください',
    minutesUnreadable:
      '議事録を読み込めませんでした。アプリを開き直してください',
    copyMinutes: '議事録をコピー',
    copyTranscript: '文字起こしをコピー',
    voices: '相手の名前',
    voiceName: (voice: string) => `${voice}の名前`,
  },

  player: {
    label: '音声',
    failed:
      '音声を再生できませんでした。文字起こしはこのまま読めます。続けて失敗するときは、アプリを開き直してください',
    retry: 'もう一度再生する',
    pause: '一時停止',
    play: '音声を聞く',
    position: '再生する位置',
    space: 'スペースキー',
    back: (seconds: number) => `${seconds} 秒戻る`,
    forward: (seconds: number) => `${seconds} 秒進む`,
    speakers: '話した人',
    speedIs: (speed: number) => `再生の速さ: ${speed} 倍`,
    times: (speed: number) => `${speed} 倍`,
    onlyHere: '音声はこの PC だけ',
    playFrom: (time: string) => `${time} から聞く`,
  },

  transcribing: {
    label: '文字起こしの進み具合',
    takeBack: '前の文字起こしに戻す',
    takeBackFailed: '元に戻せませんでした。もう一度お試しください',
    redoing: '文字起こしをやり直しています。この議事録はそのまま残ります',
    failedBody: (hasPrevious: boolean, waitsForRecording: boolean) =>
      `文字起こしできませんでした。録音${
        hasPrevious ? 'と前の文字起こし' : ''
      }は残っています。${
        waitsForRecording
          ? '今の録音が終わると、もう一度文字起こしできます。'
          : ''
      }`,
    failedAgain:
      '続けて失敗するときは、ほかのアプリを閉じて PC に余裕を作ると、うまくいくことがあります。',
    details: '詳細',
    kept: 'この会議の録音は保存してあります。',
    goesOn:
      'ほかの画面に移っても、文字起こしは続きます。アプリを終了しても、次に開いたときに続きから再開します。',
    startsAfter: {
      recording: '今の録音が終わりしだい、文字起こしを始めます。',
      meeting: '前の会議の文字起こしが終わりしだい、始めます。',
      setup: '準備ができしだい、文字起こしを始めます。',
    },
    resumesAfter: {
      recording: '今の録音が終わりしだい、文字起こしを続きから再開します。',
      meeting: '前の会議の文字起こしが終わりしだい、続きから再開します。',
      setup: '準備ができしだい、文字起こしを続きから再開します。',
    },
    thenMinutes: (assistant: string) => `続けて ${assistant} で議事録を作る`,
    thenMinutesHint: '文字起こしとメモを送ります。音声は送りません',
    change: '別の AI に変える',
    changeTo: (assistant: string) => `${assistant} に変える`,
    retry: 'もう一度文字起こしする',
    startFailed: '文字起こしを始められませんでした。もう一度お試しください',
    failed: '文字起こしできませんでした',
    running: '文字起こしをしています',
    waiting: '文字起こしの順番を待っています',
    recordNext: '次の会議を録音する',
    remaining: {
      unknown: '残り時間を計算しています',
      soon: 'まもなく終わります',
      minutes: (n: number) => `あと ${n} 分ほど`,
    },
  },

  previous: {
    earlier: '前回',
    later: '次回',
    is: (which: string, meeting: ReactNode) => (
      <>
        {which}は、{meeting}
      </>
    ),
    sameCompany: (company: string) => `前回と同じ ${company} の会議にしました`,
    failed: '前回の会議を変更できませんでした。もう一度お試しください',
    change: '変更',
    changeLabel: '前回の会議を変更',
    choose: '前回の会議を選ぶ',
    search: '前回の会議を探す',
    searchHint: '名前か日付で探す',
    body: '終わっていない「やること」と、話した人の名前の候補を引き継ぎます',
    list: '前回の会議',
    noMatch: '当てはまる会議はありません',
    untitled: '名前のない会議',
    chosen: '選択中',
    none: '前回の会議を設定しない',
    openTodos: '前回までのやること',
    todoFacts: (who: string, due: string, since: string | undefined) =>
      `担当 ${who}、期限 ${due}${since ? `、${since}` : ''}`,
  },

  share: {
    label: '共有',
    with: '共有先',
    problems: {
      'not-allowed':
        'このプロジェクトには、今は共有できません。ほかの共有先を選ぶか、「共有先を追加」からもう一度追加してください',
      gone: 'ページが見つかりません。もう一度保存すると、共有できます',
      share:
        '共有できませんでした。ネットワークを確認して、もう一度お試しください',
      'take-back':
        '共有を取り消せませんでした。ネットワークを確認して、もう一度お試しください',
      browser: 'ブラウザを開けませんでした。もう一度お試しください',
    },
    withMinutes: '議事録、文字起こし、メモ',
    withoutMinutes: '文字起こしとメモ',
    elsewhere:
      'Artifact Share で共有先が変わったので、アプリからは変更できません',
    sharedThere: 'Artifact Share で共有しています',
    openPage: 'ページを開いて確認',
    unknown: '今の共有先を確認できませんでした',
    checking: '共有先を確認しています',
    checkAgain: 'もう一度確認',
    add: '共有先を追加',
    addHint:
      '今は自分だけが見られます。このアプリから共有できるプロジェクトを、ブラウザで追加します。追加はプロジェクトごとに 1 回だけです',
    more: '共有先を追加（ブラウザで開く）',
    cannotPost: '投稿する権限がありません',
    readers: (isWorkspace: boolean, hasGuests: boolean) =>
      isWorkspace
        ? `社内全員${hasGuests ? 'と、プロジェクトの社外メンバー' : ''}`
        : `プロジェクトのメンバー${hasGuests ? '（社外を含む）' : ''}`,
    sharing: '共有しています',
    onlyYou: '今見られるのは自分だけです',
    before: (readers: ReactNode, what: string, isSynced: boolean) => (
      <>
        まだ共有していません。共有すると、{readers}が、{what}を見られます
        {isSynced && '。あとで直した内容も、自動で反映されます'}
      </>
    ),
    notify: (channel: string) => `Slack の #${channel} に知らせる`,
    action: (project: ReactNode) => (
      <>
        {project}
        <span className="-ml-1 shrink-0 whitespace-pre"> に共有</span>
      </>
    ),
    withNow: '共有先',
    sharedWith: (project: string): ReactNode => (
      <>
        {project}
        <span className="text-muted-foreground"> に共有しています</span>
      </>
    ),
    takeBack: '共有を取り消す',
    takingBack: '取り消しています',
    after: (readers: ReactNode, what: string, isSynced: boolean) => (
      <>
        {readers}が、{what}を見られます
        {isSynced && '。直した内容も、自動で反映されます'}
        。取り消すと、自分だけが見られる状態に戻ります。すでに読まれた内容と、Slack
        に知らせた投稿は残ります
      </>
    ),
  },

  write: {
    title: '議事録を作る',
    lead: '決まったこと、やること、話したことにまとめます。',
    inBrowser: (place: string) =>
      `文字起こしとメモを、自分だけが見られるファイルとして ${place} に保存し、ブラウザの AI で議事録を作ります。できた議事録は、ここに表示されます。`,
    inApp: (assistant: string) =>
      `文字起こしとメモを ${assistant} に送ります。`,
    noAudio: '音声は送りません。',
    companyPlace: (company: string) => `${company} の Artifact Share`,
    with: (assistant: string) => `${assistant} で作る`,
    withInBrowser: (assistant: string) => `ブラウザの ${assistant} で作る`,
    withBrowser: 'ブラウザの AI で作る',
    withinApp: 'アプリの中で作る',
    otherwise: '別の AI で作る',
    startFailed: '議事録を作り始められませんでした。もう一度お試しください',
    syncs: '直した内容は、Artifact Share のページにも自動で保存します',
    savesPrivately:
      'Artifact Share には、自分だけが見られるファイルとして保存します。共有する相手は、そこで選びます',
    redoLater: '文字起こしが終わると作り直せます',
    redo: (assistant: string) => `${assistant} で作り直す`,
    redoOtherwise: '別の AI で作り直す',
    redoTitle: '議事録を作り直しますか？',
    redoBody: (assistant: string) =>
      `この議事録で直した内容は消えて、${assistant} が作る新しい議事録に置き換わります。元に戻せません。`,
    redoAction: '作り直す',
    label: '議事録の作成',
    next: (assistant: string) => `このあと ${assistant} で議事録を作ります`,
    startsAfter: (title: string) =>
      `前回の「${title}」の議事録ができたら始めます。ほかの画面に移ってもかまいません`,
    startsAfterEnglish:
      '英語の部分の文字起こしが終わったら始めます。ほかの画面に移ってもかまいません',
    writing: (assistant: string) => `${assistant} で議事録を作っています`,
    writingHint: '長い会議では数分かかります。ほかの画面に移っても続きます',
    failed: (assistant: string) =>
      `${assistant} で議事録を作れませんでした。録音と文字起こしは残っています。${assistant} がふだんどおり使えるか（ログイン、利用上限など）を確認してください`,
    offline:
      'Artifact Share に接続できませんでした。ネットワークを確認してください。自動でやり直します',
    late: (assistant: string) =>
      `議事録がまだ届いていません。${assistant} の画面で、指示を送信したか、処理が止まっていないかを確認してください`,
    showsHere:
      'できあがると、ここに自動で表示します。ほかの画面に移ってもかまいません',
    receiving: '議事録の受け取り',
    waitingFor: (assistant: string) =>
      `${assistant} が議事録を作るのを待っています`,
    reading: '議事録の読み込み',
    unreadable: '議事録を読み込めませんでした',
    unreadableBody:
      '指示と違う形で書かれていました。書き直しの指示を同じチャットに貼り付けて送信すると、ここに表示されます',
    copyRewrite: '書き直しの指示をコピー',
    openThere: 'Artifact Share で開く',
    copyRequest: '指示をコピー',
    back: '会議に戻る',
    send: (assistant: string) => `${assistant} で指示を送信してください`,
    paste: (assistant: string) => `指示を ${assistant} に貼り付けてください`,
    sendBody: (assistant: string) =>
      `ブラウザで ${assistant} を開き、入力欄に指示を入れました。送信すると、${assistant} が議事録を作ります。`,
    pasteBody: (assistant: string) =>
      `ブラウザを開けませんでした。指示をコピーして、${assistant} に貼り付けて送信してください`,
    firstTime: (assistant: string) =>
      `初めて使うときは、先に ${assistant} の設定で Artifact Share をコネクタに追加してください。`,
    openAgain: (assistant: string) => `${assistant} をもう一度開く`,
    emptyField: '入力欄が空のときは、指示をコピーして貼り付けてください',
  },

  minutes: {
    overview: '要点',
    none: 'ありません',
    decisions: '決まったこと',
    decision: (n: number) => `決まったこと ${n}`,
    decisionPlaceholder: '決まったことを入力',
    addDecision: '決まったことを追加',
    decisionRemoved: '決まったことを削除しました',
    todos: 'やること',
    todo: (n: number) => `やること ${n}`,
    todoPlaceholder: 'やることを入力',
    addTodo: 'やることを追加',
    todoRemoved: 'やることを削除しました',
    what: '内容',
    who: '担当',
    due: '期限',
    tools: '時刻と操作',
    finish: (n: number) => `やること ${n} を完了にする`,
    finished: '完了',
    topics: '話したこと',
    topic: (n: number) => `話題 ${n}`,
    topicPlaceholder: '話題を入力',
    addTopic: '話題を追加',
    topicRemoved: '話題を削除しました',
    point: (topic: number, n: number) => `話題 ${topic} の ${n} 行目`,
    pointPlaceholder: '話したことを入力',
    addPoint: '話したことを追加',
    pointRemoved: '話したことを削除しました',
    unsure: (count: number) =>
      `AI が書いた内容に、不確かなところが ${count} か所あります。時刻を押すと、音声で確認できます`,
    goThrough: '順に見る',
    confirm: '確認済みにする',
    confirmHint: '「要確認」の印を外す',
    remove: '削除',
    removeNamed: (name: string) => `${name}を削除`,
    enter: (label: string) => `${label}を入力`,
    pickDate: '日付を選ぶ',
    dueDays: { today: '今日', tomorrow: '明日', monday: '来週の月曜' },
  },

  questions: {
    label: 'AI からの確認',
    count: (n: number) => `AI から確認したいことが ${n} 件あります`,
    laterHint:
      '答えるまで、共有するページとコピーした文章には「（要確認）」と付きます',
    resume: '質問に答える',
    over: '確認が終わりました。議事録に反映しました',
    takeBack: '前の答えを取り消す',
    left: (n: number) => `AI からの確認、残り ${n} 件`,
    showPlace: '場所を見る',
    askElse: 'ほかの指示を書く',
    listen: 'この発言を聞く',
    examples: { who: '例: 佐藤さん', due: '例: 来週の水曜' },
    rightAnswer: '正しい内容',
    instead: (was: string) => `「${was}」の代わりに入れる言葉`,
    answer: '答える',
    back: '選択肢に戻る',
    result: '直したあと: ',
    keep: '今のままにする',
    own: '自分で入力する',
    later: 'あとで',
  },

  revise: {
    label: 'AI への指示',
    writing: (assistant: string) => `${assistant} が返事を書いています`,
    late: 'まだ続いています。ほかの会議を見ながら待てます',
    hint: '1、2 分かかることがあります。ほかの会議を開いても続きます',
    asked: (words: string) => `送った内容: ${words}`,
    failed: (assistant: string) =>
      `返事を受け取れませんでした。議事録は変わっていません。もう一度送ってください。同じエラーが続くときは、${assistant} がふだんどおり使えるか（ログイン、利用上限など）を確認してください`,
    sendElsewhere: '別の AI に送る',
    sendTo: (assistant: string) => `${assistant} に送る`,
    closeReply: '返事を閉じる',
    unchanged: '議事録は変えていません',
    removed: (texts: string[]) =>
      `議事録から消えたもの: ${texts.map((text) => `「${text}」`).join('')}`,
    undoLast: '1 つ前の変更を元に戻す',
    showChanges: '直したところを順に見る',
    field: '直したいこと、聞きたいこと',
    placeholder: '直したいこと、聞きたいことを書く',
    send: '送る',
    sends: (assistant: string) =>
      `${assistant} に文字起こし、メモ、議事録も送ります。音声は送りません`,
    examples: '。例: 「最初のまとめを短く」「公開日はいつに決まった？」',
  },
}

export type Text = typeof ja
