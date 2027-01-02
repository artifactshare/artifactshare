//! Ties the programs that this one starts to its own life.

use std::io;
use std::process::{Child, Command};

/// From now on, Windows stops every program started by this one as soon as this one ends, however
/// it ends. Otherwise the speech runtime would go on alone and slow down the next try.
#[cfg(windows)]
pub fn stop_children_with_this_process() -> std::io::Result<()> {
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: the pointers are valid for the calls. The handle stays open on purpose, because
    // closing it, which Windows does when this process ends, is what stops the programs.
    let done = unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        !job.is_null()
            && SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            ) != 0
            && AssignProcessToJobObject(job, GetCurrentProcess()) != 0
    };
    if done { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

/// Elsewhere, [`spawn`] and [`kill`] see to that.
#[cfg(not(windows))]
pub fn stop_children_with_this_process() -> std::io::Result<()> {
    Ok(())
}

/// Starts a program that [`kill`] can stop with every program that it starts.
pub fn spawn(command: &mut Command) -> io::Result<Child> {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(command, 0);
    command.spawn()
}

/// Stops a program from [`spawn`] and every program that it started. On Windows, those end with it, because it
/// called [`stop_children_with_this_process`].
pub fn kill(program: &mut Child) -> io::Result<()> {
    // Once it has ended and that is known, its number may belong to another program.
    #[cfg(unix)]
    if program.try_wait()?.is_none() {
        // SAFETY: it only sends a signal.
        let sent = unsafe { libc::killpg(program.id() as libc::pid_t, libc::SIGKILL) };
        if sent != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    #[cfg(not(unix))]
    program.kill()?;
    program.wait().map(drop)
}

/// From now on, a program started by this one that lacks a library, such as Vulkan, just ends.
/// Otherwise Windows shows the user a message and waits for an answer.
#[cfg(windows)]
pub fn fail_without_a_dialog() {
    use windows_sys::Win32::System::Diagnostics::Debug::{
        SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX, SetErrorMode,
    };
    // SAFETY: it only changes the settings of this process, which the programs inherit.
    unsafe { SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX) };
}

#[cfg(not(windows))]
pub fn fail_without_a_dialog() {}

#[cfg(test)]
mod tests {
    #[test]
    fn this_process_can_be_tied_to_its_children() {
        super::stop_children_with_this_process().unwrap();
    }
}
