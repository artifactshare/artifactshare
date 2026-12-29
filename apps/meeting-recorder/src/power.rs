//! Whether the PC runs on its battery, where Windows slows the processor down.

#[cfg(windows)]
pub fn on_battery() -> Option<bool> {
    /// `SYSTEM_POWER_STATUS`.
    #[repr(C)]
    #[derive(Default)]
    struct Status {
        ac_line: u8,
        battery: [u8; 3],
        seconds: [u32; 2],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemPowerStatus(status: *mut Status) -> i32;
    }

    let mut status = Status::default();
    if unsafe { GetSystemPowerStatus(&mut status) } == 0 {
        return None;
    }
    match status.ac_line {
        0 => Some(true),
        1 => Some(false),
        _ => None,
    }
}

#[cfg(not(windows))]
pub fn on_battery() -> Option<bool> {
    None
}
