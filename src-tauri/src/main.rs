// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Bind PearEdit and all WebView2 child processes into a Win32 Job Object
    // so zero msedgewebview2.exe orphan processes remain after exit.
    let _job_guard = pearedit_lib::job::JobGuard::bind_current_process();

    #[cfg(target_os = "windows")]
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--renderer-process-limit=2",
        );
    }

    pearedit_lib::run()
}
