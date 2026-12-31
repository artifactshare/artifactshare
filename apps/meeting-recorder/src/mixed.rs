//! Both tracks of a recording as one WAV file, mixed while it is read.
//!
//! A web view cannot keep two players in step at higher speeds. Setting one back again and again
//! leaves it silent.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::Path;

use crate::track::{HEADER_BYTES, header};

pub struct MixedAudio {
    tracks: [File; 2],
    frames: u64,
}

impl MixedAudio {
    pub fn open(tracks: [&Path; 2]) -> io::Result<Self> {
        let [a, b] = tracks.map(File::open);
        let tracks = [a?, b?];
        let mut frames = 0;
        for track in &tracks {
            frames = frames.max(track.metadata()?.len().saturating_sub(HEADER_BYTES) / 2);
        }
        Ok(Self { tracks, frames })
    }

    /// Bytes in the whole file.
    pub fn size(&self) -> u64 {
        HEADER_BYTES + self.frames * 2
    }

    /// The bytes in `range`, which ends at most at [`Self::size`].
    pub fn read(&mut self, range: Range<u64>) -> io::Result<Vec<u8>> {
        // Samples start at even offsets, as the header has an even length.
        let start = range.start & !1;
        let end = range.end.next_multiple_of(2);
        let mut bytes =
            header(self.frames)[start.min(HEADER_BYTES) as usize..end.min(HEADER_BYTES) as usize].to_vec();
        let samples = start.max(HEADER_BYTES)..end.max(HEADER_BYTES);
        let [mut a, mut b] = [Vec::new(), Vec::new()];
        for (track, audio) in self.tracks.iter_mut().zip([&mut a, &mut b]) {
            track.seek(SeekFrom::Start(samples.start))?;
            track.take(samples.end - samples.start).read_to_end(audio)?;
            audio.resize((samples.end - samples.start) as usize, 0);
        }
        for (a, b) in a.as_chunks().0.iter().zip(b.as_chunks().0) {
            let sum = i16::from_le_bytes(*a).saturating_add(i16::from_le_bytes(*b));
            bytes.extend(sum.to_le_bytes());
        }
        let skip = (range.start - start) as usize;
        Ok(bytes[skip..skip + (range.end - range.start) as usize].to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::track::{read_wav, write_wav};

    #[test]
    fn both_tracks_sound_together_and_the_shorter_one_ends_in_silence() {
        let folder = std::env::temp_dir().join(format!("meeting-recorder-{}-mixed", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let [mic, system, whole] = ["mic", "system", "whole"].map(|name| folder.join(name));
        write_wav(&mic, &[0.25, 0.25, 0.9]).unwrap();
        write_wav(&system, &[0.5, -0.25, 0.9, 0.5]).unwrap();

        let mut mixed = MixedAudio::open([&mic, &system]).unwrap();
        let bytes = mixed.read(0..mixed.size()).unwrap();
        for start in 0..mixed.size() {
            for end in start..=mixed.size() {
                assert_eq!(mixed.read(start..end).unwrap(), bytes[start as usize..end as usize]);
            }
        }
        std::fs::write(&whole, &bytes).unwrap();
        let samples = read_wav(&whole).unwrap();
        std::fs::remove_dir_all(folder).unwrap();

        assert_eq!(bytes[..44], header(4));
        let expected = [0.75, 0.0, 1.0, 0.5];
        assert_eq!(samples.len(), expected.len());
        assert!(samples.iter().zip(expected).all(|(a, b)| (a - b).abs() < 0.001), "{samples:?}");
    }
}
