//! Serves the audio of a meeting to the player of the screen, piece by piece.

use std::ops::Range;

use meeting_recorder::folder::Source;
use meeting_recorder::library::{Library, MeetingId};
use meeting_recorder::mixed::MixedAudio;
use tauri::http::{Request, Response, StatusCode, header};

pub const SCHEME: &str = "meeting-audio";

/// An answer stays in memory, so a long meeting goes out in pieces.
const MAX_PIECE: u64 = 1_000 * 1_024;

/// Answers `/<meeting>`.
pub fn answer(library: &Library, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let status = |status| Response::builder().status(status).body(Vec::new()).unwrap();
    let Ok(id) = request.uri().path().trim_start_matches('/').parse::<MeetingId>() else {
        return status(StatusCode::NOT_FOUND);
    };
    let folder = library.recording(id);
    let mut audio = match MixedAudio::open([&folder.audio(Source::Mic), &folder.audio(Source::System)]) {
        Ok(audio) => audio,
        Err(error) => {
            eprintln!("cannot open the audio of {id}: {error}");
            return status(StatusCode::NOT_FOUND);
        }
    };
    let size = audio.size();
    let wanted = request.headers().get(header::RANGE).and_then(|range| range.to_str().ok());
    let Some(range) = piece(wanted.unwrap_or("bytes=0-"), size) else {
        return status(StatusCode::RANGE_NOT_SATISFIABLE);
    };
    match audio.read(range.clone()) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, "audio/wav")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, bytes.len())
            .header(header::CONTENT_RANGE, format!("bytes {}-{}/{size}", range.start, range.end - 1))
            .body(bytes)
            .unwrap(),
        Err(error) => {
            eprintln!("cannot read the audio of {id}: {error}");
            status(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

/// The part of a file of `size` bytes to send for a `Range` header.
fn piece(range: &str, size: u64) -> Option<Range<u64>> {
    let (start, last) = range.strip_prefix("bytes=")?.split_once('-')?;
    let start: u64 = start.parse().ok()?;
    let end = if last.is_empty() { size } else { last.parse::<u64>().ok()?.saturating_add(1).min(size) };
    (start < end).then(|| start..end.min(start + MAX_PIECE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_player_gets_the_part_it_asks_for_up_to_one_piece() {
        assert_eq!(piece("bytes=0-1", 100), Some(0..2));
        assert_eq!(piece("bytes=40-", 100), Some(40..100));
        assert_eq!(piece("bytes=40-500", 100), Some(40..100));
        assert_eq!(piece("bytes=5-", 9_000_000), Some(5..5 + MAX_PIECE));
        for wrong in ["bytes=100-", "bytes=9-3", "bytes=-5", "bytes=a-b", "items=0-1", ""] {
            assert_eq!(piece(wrong, 100), None, "{wrong}");
        }
    }
}
