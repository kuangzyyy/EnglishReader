use crate::error::AppError;

#[cfg(windows)]
mod windows {
    use super::AppError;
    use std::{ptr, slice};
    use windows_sys::Win32::Foundation::{ERROR_NOT_FOUND, GetLastError};
    use windows_sys::Win32::Security::Credentials::*;

    fn target(value: &str) -> Vec<u16> {
        value.encode_utf16().chain([0]).collect()
    }

    pub fn read(name: &str) -> Result<Option<String>, AppError> {
        let name = target(name);
        let mut output = ptr::null_mut();
        // WinCred owns the returned buffer until CredFree.
        unsafe {
            if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut output) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err(AppError::Ai("ai_credentials"))
                };
            }
            let credential = &*output;
            let result = if credential.CredentialBlobSize == 0 {
                Ok(None)
            } else {
                let bytes = slice::from_raw_parts(
                    credential.CredentialBlob,
                    credential.CredentialBlobSize as usize,
                );
                String::from_utf8(bytes.to_vec())
                    .map(Some)
                    .map_err(|_| AppError::Ai("ai_credentials"))
            };
            CredFree(output.cast());
            result
        }
    }

    pub fn write(name: &str, key: &str) -> Result<(), AppError> {
        if key.is_empty() || key.len() > 2400 || !key.bytes().all(|b| (33..=126).contains(&b)) {
            return Err(AppError::Ai("ai_credentials"));
        }
        let mut name = target(name);
        let mut user = target("EnglishReader");
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            CredentialBlobSize: key.len() as u32,
            CredentialBlob: key.as_ptr().cast_mut(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: user.as_mut_ptr(),
            ..Default::default()
        };
        // All buffers are alive for this synchronous call.
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            return Err(AppError::Ai("ai_credentials"));
        }
        Ok(())
    }

    pub fn delete(name: &str) -> Result<(), AppError> {
        let name = target(name);
        if unsafe {
            CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) == 0
                && GetLastError() != ERROR_NOT_FOUND
        } {
            return Err(AppError::Ai("ai_credentials"));
        }
        Ok(())
    }
}

#[cfg(windows)]
pub use windows::{delete, read, write};

#[cfg(not(windows))]
pub fn read(_: &str) -> Result<Option<String>, AppError> {
    Err(AppError::Ai("ai_credentials"))
}
#[cfg(not(windows))]
pub fn write(_: &str, _: &str) -> Result<(), AppError> {
    Err(AppError::Ai("ai_credentials"))
}
#[cfg(not(windows))]
pub fn delete(_: &str) -> Result<(), AppError> {
    Err(AppError::Ai("ai_credentials"))
}
