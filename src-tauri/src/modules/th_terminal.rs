//! Launch profile for the embedded PTY terminal.
//!
//! An app started from Finder, the Dock or an installer inherits launchd's
//! minimal environment (`PATH=/usr/bin:/bin:/usr/sbin:/sbin`, no `TERM`, no
//! `LANG`). Spawning a bare non-login shell from there skips `~/.zprofile` /
//! `~/.bash_profile`, so Homebrew and other PATH setup, prompt configuration
//! and locale are missing, and line editing degrades without `TERM`.
//! `tauri dev` hid this because the app inherited the developer's terminal
//! environment. Terminal.app and iTerm2 start every macOS session as a login
//! shell; the profile below mirrors that behaviour.

use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use tauri::{AppHandle, Manager};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLaunchProfile {
    pub shell: String,
    pub args: Vec<String>,
    /// Variables added on top of the app's own environment.
    pub env: BTreeMap<String, String>,
    pub cwd: Option<String>,
}

#[tauri::command]
pub fn get_terminal_launch_profile(app: AppHandle) -> Result<TerminalLaunchProfile, String> {
    let shell = resolve_shell();
    let args = login_args(&shell);
    let cwd = app
        .path()
        .home_dir()
        .ok()
        .map(|path| path.to_string_lossy().into_owned());

    Ok(TerminalLaunchProfile {
        shell,
        args,
        env: terminal_env(&app.package_info().version.to_string()),
        cwd,
    })
}

#[cfg(windows)]
fn resolve_shell() -> String {
    "powershell.exe".to_string()
}

#[cfg(unix)]
fn resolve_shell() -> String {
    // The directory-service record is what Terminal.app uses; $SHELL can be
    // stale after `chsh` until the next login.
    let candidates = [passwd_login_shell(), std::env::var("SHELL").ok()];
    for candidate in candidates.into_iter().flatten() {
        if is_usable_shell(&candidate) {
            return candidate;
        }
    }

    let fallback = if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/bin/bash"
    };
    if is_usable_shell(fallback) {
        fallback.to_string()
    } else {
        "/bin/sh".to_string()
    }
}

#[cfg(unix)]
fn passwd_login_shell() -> Option<String> {
    use std::ffi::CStr;

    let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
    let mut result: *mut libc::passwd = std::ptr::null_mut();
    let mut buffer = vec![0 as libc::c_char; 16 * 1024];
    let status = unsafe {
        libc::getpwuid_r(
            libc::getuid(),
            &mut entry,
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut result,
        )
    };
    if status != 0 || result.is_null() || entry.pw_shell.is_null() {
        return None;
    }

    let shell = unsafe { CStr::from_ptr(entry.pw_shell) }
        .to_str()
        .ok()?
        .trim();
    (!shell.is_empty()).then(|| shell.to_string())
}

#[cfg(unix)]
fn is_usable_shell(path: &str) -> bool {
    use std::os::unix::fs::PermissionsExt;

    let path = Path::new(path);
    let blocked = matches!(
        path.file_name().and_then(|name| name.to_str()),
        Some("nologin" | "false")
    );
    !blocked
        && path.is_absolute()
        && std::fs::metadata(path)
            .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
}

/// Login-shell flag for shells known to accept `-l`. Only macOS terminals
/// conventionally start login shells; Linux desktop sessions already export
/// the profile environment and terminals there start interactive shells.
fn login_args(shell: &str) -> Vec<String> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    let name = Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    match name {
        "zsh" | "bash" | "sh" | "dash" | "ksh" | "mksh" | "fish" | "tcsh" | "csh" | "nu" => {
            vec!["-l".to_string()]
        }
        _ => Vec::new(),
    }
}

fn terminal_env(version: &str) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    if cfg!(unix) {
        // xterm.js implements xterm-256color and 24-bit colour.
        env.insert("TERM".to_string(), "xterm-256color".to_string());
        env.insert("COLORTERM".to_string(), "truecolor".to_string());
    }
    env.insert("TERM_PROGRAM".to_string(), "Thanatology".to_string());
    env.insert("TERM_PROGRAM_VERSION".to_string(), version.to_string());

    #[cfg(target_os = "macos")]
    if let Some(lang) = default_utf8_lang() {
        env.insert("LANG".to_string(), lang);
    }
    env
}

/// GUI apps on macOS get no locale variables, which leaves shells in the C
/// locale (broken UTF-8 filenames and line editing). Derive a UTF-8 locale
/// from the user's preferred language when none is set, falling back to
/// en_US.UTF-8 when that combination is not installed (e.g. `en_FR`).
#[cfg(target_os = "macos")]
fn default_utf8_lang() -> Option<String> {
    let already_set = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .any(|key| std::env::var(key).is_ok_and(|value| !value.is_empty()));
    if already_set {
        return None;
    }

    let preferred = sys_locale::get_locale()
        .and_then(|tag| posix_utf8_locale(&tag))
        .filter(|locale| Path::new("/usr/share/locale").join(locale).is_dir());
    Some(preferred.unwrap_or_else(|| "en_US.UTF-8".to_string()))
}

/// `fr-FR` / `zh-Hans-CN` (BCP 47) -> `fr_FR.UTF-8` / `zh_CN.UTF-8`.
#[cfg(any(target_os = "macos", test))]
fn posix_utf8_locale(tag: &str) -> Option<String> {
    let mut parts = tag.split(['-', '_']);
    let language = parts.next()?.to_ascii_lowercase();
    let region = parts
        .rfind(|part| part.len() == 2 && part.chars().all(|c| c.is_ascii_alphabetic()))?
        .to_ascii_uppercase();
    (language.len() >= 2 && language.chars().all(|c| c.is_ascii_alphabetic()))
        .then(|| format!("{language}_{region}.UTF-8"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_bcp47_tags_to_posix_locales() {
        assert_eq!(posix_utf8_locale("fr-FR").as_deref(), Some("fr_FR.UTF-8"));
        assert_eq!(posix_utf8_locale("en_FR").as_deref(), Some("en_FR.UTF-8"));
        assert_eq!(
            posix_utf8_locale("zh-Hans-CN").as_deref(),
            Some("zh_CN.UTF-8")
        );
        assert_eq!(posix_utf8_locale("en"), None);
        assert_eq!(posix_utf8_locale(""), None);
    }

    #[test]
    fn login_flag_only_for_known_shells_on_macos() {
        let expected: Vec<String> = if cfg!(target_os = "macos") {
            vec!["-l".to_string()]
        } else {
            Vec::new()
        };
        assert_eq!(login_args("/bin/zsh"), expected);
        assert_eq!(login_args("/opt/homebrew/bin/fish"), expected);
        assert!(login_args("/usr/local/bin/elvish").is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn resolves_an_executable_shell() {
        let shell = resolve_shell();
        assert!(is_usable_shell(&shell), "unusable shell {shell}");
    }
}
