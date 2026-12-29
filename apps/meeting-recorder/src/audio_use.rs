//! Tells which programs use the microphone or play sound right now. Hears nothing of it, so no
//! system asks for a permission.

use anyhow::Result;
use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AudioUse {
    /// The bundle identifier on macOS, such as `us.zoom.xos`, and the file name on Windows, such as
    /// `Zoom.exe`. A program can appear more than once.
    pub program: String,
    pub listens: bool,
    pub plays: bool,
}

#[cfg(target_os = "macos")]
pub fn now() -> Result<Vec<AudioUse>> {
    macos::now()
}

#[cfg(windows)]
pub fn now() -> Result<Vec<AudioUse>> {
    windows::now()
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn now() -> Result<Vec<AudioUse>> {
    Ok(Vec::new())
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::mem::MaybeUninit;
    use std::ptr::{NonNull, null};

    use anyhow::{Result, ensure};
    use objc2_core_audio::*;
    use objc2_core_foundation::{CFRetained, CFString};

    use super::AudioUse;

    pub fn now() -> Result<Vec<AudioUse>> {
        let processes = processes()?;
        // A process can end between the calls, so one that does not answer is left out.
        let audio_use = |process| {
            let listens = flag(process, kAudioProcessPropertyIsRunningInput)?;
            let plays = flag(process, kAudioProcessPropertyIsRunningOutput)?;
            if !listens && !plays {
                return None;
            }
            Some(AudioUse { program: bundle(process)?, listens, plays })
        };
        Ok(processes.into_iter().filter_map(audio_use).collect())
    }

    fn address(selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress {
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain,
        }
    }

    fn processes() -> Result<Vec<AudioObjectID>> {
        let system = kAudioObjectSystemObject as AudioObjectID;
        let mut address = address(kAudioHardwarePropertyProcessObjectList);
        let mut size = 0;
        let status = unsafe {
            AudioObjectGetPropertyDataSize(system, (&mut address).into(), 0, null(), (&mut size).into())
        };
        ensure!(status == 0, "cannot count the programs that use audio: {status}");
        // Room for some that start in between. More of them would be an error, and the next look works.
        size += 16 * size_of::<AudioObjectID>() as u32;
        let mut processes = vec![0; size as usize / size_of::<AudioObjectID>()];
        let data = NonNull::from(processes.as_mut_slice()).cast::<c_void>();
        let status = unsafe {
            AudioObjectGetPropertyData(system, (&mut address).into(), 0, null(), (&mut size).into(), data)
        };
        ensure!(status == 0, "cannot list the programs that use audio: {status}");
        processes.truncate(size as usize / size_of::<AudioObjectID>());
        Ok(processes)
    }

    fn flag(process: AudioObjectID, selector: AudioObjectPropertySelector) -> Option<bool> {
        unsafe { property::<u32>(process, selector) }.map(|value| value != 0)
    }

    fn bundle(process: AudioObjectID) -> Option<String> {
        // The caller owns the string.
        let string = unsafe { property::<*mut CFString>(process, kAudioProcessPropertyBundleID) }?;
        Some(unsafe { CFRetained::from_raw(NonNull::new(string)?) }.to_string())
    }

    /// # Safety
    /// `T` must be the type of the property.
    unsafe fn property<T>(process: AudioObjectID, selector: AudioObjectPropertySelector) -> Option<T> {
        let mut address = address(selector);
        let mut value = MaybeUninit::<T>::uninit();
        let mut size = size_of::<T>() as u32;
        let data = NonNull::from(&mut value).cast::<c_void>();
        let status = unsafe {
            AudioObjectGetPropertyData(process, (&mut address).into(), 0, null(), (&mut size).into(), data)
        };
        (status == 0 && size as usize == size_of::<T>()).then(|| unsafe { value.assume_init() })
    }
}

#[cfg(windows)]
mod windows {
    use std::collections::BTreeMap;
    use std::path::Path;

    use anyhow::Result;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::*;
    use windows::Win32::System::Threading::*;
    use windows::core::{Interface, PWSTR};

    use super::AudioUse;

    pub fn now() -> Result<Vec<AudioUse>> {
        // Stays initialized for the thread, which looks again and again. A thread that already chose
        // another model works as well.
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let mut uses = BTreeMap::<u32, (bool, bool)>::new();
        for id in active(eCapture)? {
            uses.entry(id).or_default().0 = true;
        }
        for id in active(eRender)? {
            uses.entry(id).or_default().1 = true;
        }
        let audio_use = |(id, (listens, plays))| Some(AudioUse { program: program(id)?, listens, plays });
        Ok(uses.into_iter().filter_map(audio_use).collect())
    }

    /// The processes with a running stream on any device of this direction.
    fn active(direction: EDataFlow) -> windows::core::Result<Vec<u32>> {
        let mut processes = Vec::new();
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let devices = devices.EnumAudioEndpoints(direction, DEVICE_STATE_ACTIVE)?;
            for device in 0..devices.GetCount()? {
                // A device can be unplugged between the calls.
                let Ok(manager) = devices.Item(device)?.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)
                else {
                    continue;
                };
                let sessions = manager.GetSessionEnumerator()?;
                for session in 0..sessions.GetCount()? {
                    let Ok(session) = sessions.GetSession(session) else { continue };
                    if session.GetState()? == AudioSessionStateActive {
                        processes.push(session.cast::<IAudioSessionControl2>()?.GetProcessId()?);
                    }
                }
            }
        }
        Ok(processes)
    }

    fn program(id: u32) -> Option<String> {
        let mut path = [0; 1024];
        let mut length = path.len() as u32;
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id).ok()?;
            let path = PWSTR(path.as_mut_ptr());
            let named = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, path, &mut length);
            let _ = CloseHandle(process);
            named.ok()?;
        }
        let path = String::from_utf16_lossy(&path[..length as usize]);
        Some(Path::new(&path).file_name()?.to_string_lossy().into_owned())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_system_answers() {
        let uses = super::now().unwrap();
        assert!(uses.iter().all(|u| !u.program.is_empty() && (u.listens || u.plays)), "{uses:?}");
    }
}
