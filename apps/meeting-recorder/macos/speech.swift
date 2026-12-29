// Transcribes Japanese with the recognizer built into macOS 26 and later.
//
//   macos-speech live <seconds> <wav>...   feeds the files at speaking speed, all at once, and prints JSON
//   macos-speech file <wav>                transcribes one recording as fast as possible, and prints each
//                                          phrase as a line of JSON once it is final

import AVFoundation
import Speech

struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

struct StreamResult: Encodable {
    let updates: Int
    /// For each tenth of a second of audio, how long after it was spoken its text arrived.
    let lags: [Double]
    let transcript: String
}

struct Phrase: Encodable {
    let start: Double
    let end: Double
    let text: String
}

@available(macOS 26, *)
func makeTranscriber(_ reporting: Set<SpeechTranscriber.ReportingOption>) async throws -> SpeechTranscriber {
    guard SpeechTranscriber.isAvailable else { throw Failure("この Mac は対応していません") }
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "ja-JP")) else {
        throw Failure("日本語に対応していません")
    }
    let transcriber = SpeechTranscriber(
        locale: locale, transcriptionOptions: [], reportingOptions: reporting, attributeOptions: [])
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        try await request.downloadAndInstall()
    }
    return transcriber
}

@available(macOS 26, *)
func transcribe(file: URL) async throws {
    let transcriber = try await makeTranscriber([])
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    async let printing: Void = printPhrases(of: transcriber)
    if let end = try await analyzer.analyzeSequence(from: AVAudioFile(forReading: file)) {
        try await analyzer.finalizeAndFinish(through: end)
    } else {
        await analyzer.cancelAndFinishNow()
    }
    try await printing
}

@available(macOS 26, *)
func printPhrases(of transcriber: SpeechTranscriber) async throws {
    for try await result in transcriber.results {
        let phrase = Phrase(
            start: result.range.start.seconds, end: result.range.end.seconds, text: String(result.text.characters))
        FileHandle.standardOutput.write(try JSONEncoder().encode(phrase) + Data("\n".utf8))
    }
}

@available(macOS 26, *)
struct LiveStream {
    static let step = 0.1

    let transcriber: SpeechTranscriber
    let analyzer: SpeechAnalyzer
    let audio: AVAudioPCMBuffer

    init(file: URL) async throws {
        transcriber = try await makeTranscriber([.volatileResults, .fastResults])
        analyzer = SpeechAnalyzer(modules: [transcriber])
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw Failure("使える音声形式がありません")
        }
        audio = try load(file, as: format)
        try await analyzer.prepareToAnalyze(in: format)
    }

    func run(seconds: Double, from start: ContinuousClock.Instant) async throws -> StreamResult {
        async let reading = read(from: start)
        let (inputs, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
        try await analyzer.start(inputSequence: inputs)
        let frames = AVAudioFrameCount(audio.format.sampleRate * Self.step)
        let steps = Int(seconds / Self.step)
        var position: AVAudioFrameCount = 0
        for i in 1...steps {
            try await Task.sleep(until: start + .seconds(Double(i) * Self.step), clock: .continuous)
            if position + frames > audio.frameLength { position = 0 }
            feed.yield(AnalyzerInput(buffer: try slice(audio, at: position, frames: frames)))
            position += frames
        }
        feed.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()

        let (arrivals, transcript) = try await reading
        var lags: [Double] = []
        var next = 0
        for i in 1...steps {
            let spoken = Double(i) * Self.step
            while next < arrivals.count, arrivals[next].end < spoken { next += 1 }
            if next == arrivals.count { break }
            lags.append(max(0, arrivals[next].at - spoken))
        }
        return StreamResult(updates: arrivals.count, lags: lags, transcript: transcript)
    }

    /// `end` is how much audio the text covers, `at` is when it arrived. Both count from `start`.
    private func read(
        from start: ContinuousClock.Instant
    ) async throws -> (arrivals: [(end: Double, at: Double)], transcript: String) {
        var arrivals: [(end: Double, at: Double)] = []
        var transcript = ""
        for try await result in transcriber.results {
            arrivals.append((result.range.end.seconds, (ContinuousClock.now - start) / .seconds(1)))
            if result.isFinal { transcript += String(result.text.characters) }
        }
        return (arrivals, transcript)
    }
}

func load(_ url: URL, as format: AVAudioFormat) throws -> AVAudioPCMBuffer {
    let file = try AVAudioFile(forReading: url)
    let length = AVAudioFrameCount(file.length)
    let ratio = format.sampleRate / file.processingFormat.sampleRate
    guard let source = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: length),
        let target = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(length) * ratio) + 1),
        let converter = AVAudioConverter(from: file.processingFormat, to: format)
    else { throw Failure("音声を変換できません") }
    try file.read(into: source)
    var error: NSError?
    var consumed = false
    converter.convert(to: target, error: &error) { _, status in
        status.pointee = consumed ? .endOfStream : .haveData
        consumed = true
        return source
    }
    if let error { throw error }
    return target
}

func slice(_ buffer: AVAudioPCMBuffer, at position: AVAudioFrameCount, frames: AVAudioFrameCount) throws
    -> AVAudioPCMBuffer
{
    guard let part = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: frames) else {
        throw Failure("音声を変換できません")
    }
    part.frameLength = frames
    let width = Int(buffer.format.streamDescription.pointee.mBytesPerFrame)
    let from = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
    let to = UnsafeMutableAudioBufferListPointer(part.mutableAudioBufferList)
    for (source, target) in zip(from, to) {
        memcpy(target.mData!, source.mData! + Int(position) * width, Int(frames) * width)
    }
    return part
}

@main
struct Main {
    static func main() async {
        do {
            guard #available(macOS 26, *) else { throw Failure("macOS 26 以降が必要です") }
            let arguments = Array(CommandLine.arguments.dropFirst())
            switch arguments.first {
            case "live":
                guard arguments.count > 2, let seconds = Double(arguments[1]) else { throw Failure("usage") }
                var streams: [LiveStream] = []
                for path in arguments.dropFirst(2) {
                    streams.append(try await LiveStream(file: URL(fileURLWithPath: path)))
                }
                let start = ContinuousClock.now
                let results = try await withThrowingTaskGroup(of: (Int, StreamResult).self) { group in
                    for (i, stream) in streams.enumerated() {
                        group.addTask { (i, try await stream.run(seconds: seconds, from: start)) }
                    }
                    return try await group.reduce(into: []) { $0.append($1) }.sorted { $0.0 < $1.0 }.map(\.1)
                }
                FileHandle.standardOutput.write(try JSONEncoder().encode(results))
            case "file":
                guard arguments.count == 2 else { throw Failure("usage") }
                try await transcribe(file: URL(fileURLWithPath: arguments[1]))
            default:
                throw Failure("usage")
            }
        } catch {
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }
}
