#[cfg(target_os = "windows")]
mod imp {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;

    /// Keeps a Win32 Job Object alive for the lifetime of `PearEdit.exe`.
    /// Windows automatically reclaims all child `msedgewebview2.exe` processes when the app exits.
    pub struct JobGuard {
        handle: HANDLE,
    }

    impl JobGuard {
        pub fn bind_current_process() -> Option<Self> {
            unsafe {
                let job = match CreateJobObjectW(None, None) {
                    Ok(j) => j,
                    Err(e) => {
                        eprintln!("[PearEdit] CreateJobObjectW failed: {e}");
                        return None;
                    }
                };
                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let res = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if let Err(e) = res {
                    eprintln!("[PearEdit] SetInformationJobObject failed: {e}");
                    let _ = CloseHandle(job);
                    return None;
                }
                if let Err(e) = AssignProcessToJobObject(job, GetCurrentProcess()) {
                    eprintln!(
                        "[PearEdit] AssignProcessToJobObject failed: {e}; WebView2 children may outlive exit"
                    );
                    let _ = CloseHandle(job);
                    return None;
                }
                Some(Self { handle: job })
            }
        }
    }

    impl Drop for JobGuard {
        fn drop(&mut self) {
            if !self.handle.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.handle);
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    pub struct JobGuard;

    impl JobGuard {
        pub fn bind_current_process() -> Option<Self> {
            Some(Self)
        }
    }
}

pub use imp::JobGuard;
