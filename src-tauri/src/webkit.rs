//! WebKitGTK draws through its DMA-BUF renderer by default since 2.42, and on NVIDIA's driver that renderer goes wrong
//! twice:
//! - it needs GBM, which NVIDIA's driver has only from 495 on, and older GPUs (Kepler and earlier) are stuck on the
//!   470 legacy branch, so there the window stays empty ("Failed to create GBM buffer", #278);
//! - on newer drivers (seen with WebKitGTK 2.52 and NVIDIA 580) the web process leaks a `sync_file` descriptor of
//!   NVIDIA's fences on every surface it creates (start, a window resize) and never closes them; at the open-file limit
//!   (1024 for apps started from a desktop menu) it cannot create shared memory or fences any more, and the window
//!   freezes (#428).
//!
//! So on any NVIDIA driver Sextant turns the renderer off as `WEBKIT_DISABLE_DMABUF_RENDERER=1` would, unless the user
//! has set the variable themselves (to `0`, to keep it on). And on Linux it raises its soft open-file limit, which the
//! web process inherits, so a descriptor leak of WebKit's or a driver's does not end in a frozen window within the
//! hour (ADR-0174).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

/// The first NVIDIA driver with GBM support.
const FIRST_GBM_DRIVER: u32 = 495;

/// Where the loaded NVIDIA kernel module tells its version: the plain version, then the `NVRM version:` line.
#[cfg(target_os = "linux")]
const VERSION_FILES: [&str; 2] = ["/sys/module/nvidia/version", "/proc/driver/nvidia/version"];

/// The soft open-file limit Sextant raises its own to, if the hard limit allows: far above what the window needs, but
/// not the hard limit itself (often a million), which every child (a shell, kubectl, helm) would inherit too.
#[cfg(target_os = "linux")]
const OPEN_FILES: u64 = 65_536;

/// The loaded NVIDIA driver's major version when the renderer was turned off; 0 when it was not.
static DMABUF_OFF_FOR: AtomicU64 = AtomicU64::new(0);
/// The soft open-file limit before it was raised; 0 when it was not.
static OPEN_FILES_WERE: AtomicU64 = AtomicU64::new(0);
static NOTED: AtomicBool = AtomicBool::new(false);

/// Disables WebKitGTK's DMA-BUF renderer when an NVIDIA driver is loaded and `WEBKIT_DISABLE_DMABUF_RENDERER` is not
/// set. Call in `main` before any thread starts. Returns whether it did; a no-op (false) elsewhere than Linux.
pub fn disable_dmabuf_on_nvidia() -> bool {
    #[cfg(target_os = "linux")]
    {
        const VAR: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
        if std::env::var_os(VAR).is_some() {
            return false;
        }
        let Some(major) = VERSION_FILES.iter().find_map(|path| {
            std::fs::read_to_string(path)
                .ok()
                .and_then(|text| nvidia_major(&text))
        }) else {
            return false;
        };
        // SAFETY: called first thing in `main`, before any other thread exists to read the environment.
        unsafe { std::env::set_var(VAR, "1") };
        DMABUF_OFF_FOR.store(u64::from(major), Ordering::Relaxed);
        true
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Raises the soft open-file limit to [`OPEN_FILES`] (or the hard limit, if lower) when it is below that. Call in
/// `main` before the web process is started. Returns whether it did; a no-op (false) elsewhere than Linux.
pub fn raise_open_file_limit() -> bool {
    #[cfg(target_os = "linux")]
    {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: getrlimit only writes the struct it is given.
        if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
            return false;
        }
        let Some(raised) = raised_soft_limit(limit.rlim_cur, limit.rlim_max) else {
            return false;
        };
        let was = limit.rlim_cur;
        limit.rlim_cur = raised;
        // SAFETY: setrlimit only reads the struct; a soft limit at most the hard one needs no privilege.
        if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) } != 0 {
            return false;
        }
        OPEN_FILES_WERE.store(was, Ordering::Relaxed);
        true
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// The soft limit to set, given the current soft and hard ones: [`OPEN_FILES`] capped by the hard limit, or none when
/// the soft limit is already that high.
#[cfg(target_os = "linux")]
fn raised_soft_limit(soft: u64, hard: u64) -> Option<u64> {
    let wanted = OPEN_FILES.min(hard);
    (soft < wanted).then_some(wanted)
}

/// What the two functions above changed, for `sextant.log` once the log is open (it is not yet in `main`); `None`
/// when they changed nothing, and from the second call on.
pub fn start_note() -> Option<String> {
    if NOTED.swap(true, Ordering::Relaxed) {
        return None;
    }
    let mut parts = Vec::new();
    let major = DMABUF_OFF_FOR.load(Ordering::Relaxed);
    if major > 0 {
        let why = if major < u64::from(FIRST_GBM_DRIVER) {
            "no GBM"
        } else {
            "its descriptor leak"
        };
        parts.push(format!(
            "WebKit's DMA-BUF renderer turned off on NVIDIA {major} ({why}; WEBKIT_DISABLE_DMABUF_RENDERER=0 keeps it)"
        ));
    }
    let was = OPEN_FILES_WERE.load(Ordering::Relaxed);
    if was > 0 {
        parts.push(format!("open-file limit raised from {was}"));
    }
    (!parts.is_empty()).then(|| parts.join("; "))
}

/// The driver's major version from either version file: `470.256.02`, or the first version after `Kernel Module`
/// in the `NVRM version:` line (`Kernel Module  470.256.02`, `Open Kernel Module for x86_64  560.35.03`).
#[cfg(target_os = "linux")]
fn nvidia_major(text: &str) -> Option<u32> {
    let rest = match text.find("Kernel Module") {
        Some(at) => &text[at + "Kernel Module".len()..],
        None => text,
    };
    let line = rest.lines().next()?;
    line.split_whitespace().find_map(|word| {
        word.split_once('.')
            .and_then(|(major, _)| major.parse().ok())
    })
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn the_major_version_is_read_from_both_files() {
        assert_eq!(nvidia_major("470.256.02\n"), Some(470));
        assert_eq!(nvidia_major("580.178.04"), Some(580));
        let proc = "NVRM version: NVIDIA UNIX x86_64 Kernel Module  470.256.02  Thu May 11 2024\n\
                    GCC version:  gcc version 13.2.0 (Ubuntu 13.2.0-23ubuntu4)\n";
        assert_eq!(nvidia_major(proc), Some(470));
        let open =
            "NVRM version: NVIDIA UNIX Open Kernel Module for x86_64  560.35.03  Release Build\n";
        assert_eq!(nvidia_major(open), Some(560));
    }

    #[test]
    fn the_open_file_limit_is_raised_within_the_hard_limit() {
        assert_eq!(raised_soft_limit(1024, 1_048_576), Some(OPEN_FILES));
        assert_eq!(raised_soft_limit(1024, 4096), Some(4096));
        assert_eq!(raised_soft_limit(4096, 4096), None);
        assert_eq!(raised_soft_limit(OPEN_FILES, 1_048_576), None);
        assert_eq!(raised_soft_limit(1_048_576, 1_048_576), None);
    }

    #[test]
    fn anything_else_is_no_version() {
        assert_eq!(nvidia_major(""), None);
        assert_eq!(nvidia_major("unknown"), None);
        assert_eq!(nvidia_major("x.1"), None);
    }
}
