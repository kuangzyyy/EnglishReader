use url::Url;

pub struct Reply {
    pub status: u32,
    pub body: Vec<u8>,
    pub retry_after: Option<u64>,
    pub request_id: Option<String>,
}

#[cfg(windows)]
mod windows {
    use super::{Reply, Url};
    use std::{ffi::c_void, ptr, time::Instant};
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Networking::WinHttp::*;

    struct Handle(*mut c_void);

    impl Handle {
        fn checked(raw: *mut c_void) -> Result<Self, &'static str> {
            if raw.is_null() {
                Err(last_error())
            } else {
                Ok(Self(raw))
            }
        }
    }

    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                WinHttpCloseHandle(self.0);
            }
        }
    }

    fn last_error() -> &'static str {
        match unsafe { GetLastError() } {
            12002 => "ai_timeout",
            12175 | 12045 | 12038 | 12037 => "ai_tls",
            _ => "ai_network",
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain([0]).collect()
    }

    fn header(request: &Handle, level: u32, name: *const u16) -> Option<String> {
        let mut storage = [0_u16; 256];
        let mut length = size_of_val(&storage) as u32;
        let result = unsafe {
            WinHttpQueryHeaders(
                request.0,
                level,
                name,
                storage.as_mut_ptr().cast(),
                &mut length,
                ptr::null_mut(),
            )
        };
        if result == 0 || length as usize > size_of_val(&storage) {
            return None;
        }
        String::from_utf16(&storage[..length as usize / 2]).ok()
    }

    fn retry_after(value: &str) -> Option<u64> {
        if let Ok(seconds) = value.trim().parse() {
            return Some(seconds);
        }
        use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
        use windows_sys::Win32::System::Time::SystemTimeToFileTime;
        let value = wide(value);
        let mut stamp = SYSTEMTIME::default();
        let mut file = FILETIME::default();
        if unsafe {
            WinHttpTimeToSystemTime(value.as_ptr(), &mut stamp) == 0
                || SystemTimeToFileTime(&stamp, &mut file) == 0
        } {
            return None;
        }
        let ticks = ((u64::from(file.dwHighDateTime)) << 32) | u64::from(file.dwLowDateTime);
        let until = ticks / 10_000_000;
        let now = super::super::store::now() as u64 + 11_644_473_600;
        Some(until.saturating_sub(now))
    }

    pub fn post(
        url: &Url,
        secret: Option<&str>,
        body: &[u8],
        timeout: u32,
    ) -> Result<Reply, &'static str> {
        let start = Instant::now();
        let agent = wide("EnglishReader/0.5");
        let host = url.host_str().ok_or("ai_config")?;
        // HTTP localhost cannot be redirected via the hosts file or a DNS resolver.
        let host = if url.scheme() == "http" && host == "localhost" {
            "127.0.0.1"
        } else {
            host.trim_matches(['[', ']'])
        };
        let host = wide(host);
        let port = url.port_or_known_default().ok_or("ai_config")?;
        let method = wide("POST");
        let path = wide(url.path());
        let mut headers =
            "Content-Type: application/json\r\nAccept: application/json\r\n".to_owned();
        if let Some(secret) = secret {
            if !secret.bytes().all(|b| (33..=126).contains(&b)) {
                return Err("ai_credentials");
            }
            headers.push_str("Authorization: Bearer ");
            headers.push_str(secret);
            headers.push_str("\r\n");
        }
        let headers = wide(&headers);
        // This transport is synchronous and each handle is scoped to one request.
        unsafe {
            let session = Handle::checked(WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_NO_PROXY,
                ptr::null(),
                ptr::null(),
                0,
            ))?;
            let ms = timeout as i32 * 1000;
            if WinHttpSetTimeouts(session.0, ms.min(10_000), ms.min(10_000), ms, ms) == 0 {
                return Err(last_error());
            }
            let connection = Handle::checked(WinHttpConnect(session.0, host.as_ptr(), port, 0))?;
            let flags = if url.scheme() == "https" {
                WINHTTP_FLAG_SECURE
            } else {
                0
            };
            let request = Handle::checked(WinHttpOpenRequest(
                connection.0,
                method.as_ptr(),
                path.as_ptr(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                flags,
            ))?;
            let never = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
            let disabled = WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
            if WinHttpSetOption(
                request.0,
                WINHTTP_OPTION_REDIRECT_POLICY,
                (&never as *const u32).cast(),
                4,
            ) == 0
                || WinHttpSetOption(
                    request.0,
                    WINHTTP_OPTION_DISABLE_FEATURE,
                    (&disabled as *const u32).cast(),
                    4,
                ) == 0
            {
                return Err(last_error());
            }
            let size = u32::try_from(body.len()).map_err(|_| "ai_context")?;
            if WinHttpSendRequest(
                request.0,
                headers.as_ptr(),
                (headers.len() - 1) as u32,
                body.as_ptr().cast(),
                size,
                size,
                0,
            ) == 0
                || WinHttpReceiveResponse(request.0, ptr::null_mut()) == 0
            {
                return Err(last_error());
            }
            let mut status = 0_u32;
            let mut length = 4_u32;
            if WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                ptr::null(),
                (&mut status as *mut u32).cast(),
                &mut length,
                ptr::null_mut(),
            ) == 0
            {
                return Err(last_error());
            }
            let retry_after = header(&request, WINHTTP_QUERY_RETRY_AFTER, ptr::null())
                .and_then(|value| retry_after(&value));
            let correlation = wide("x-request-id");
            let request_id =
                header(&request, WINHTTP_QUERY_CUSTOM, correlation.as_ptr()).filter(|value| {
                    value.len() <= 96
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                });
            let mut body = Vec::new();
            let mut chunk = [0_u8; 8192];
            loop {
                if start.elapsed().as_secs() >= u64::from(timeout) {
                    return Err("ai_timeout");
                }
                let mut read = 0;
                if WinHttpReadData(
                    request.0,
                    chunk.as_mut_ptr().cast(),
                    chunk.len() as u32,
                    &mut read,
                ) == 0
                {
                    return Err(last_error());
                }
                if read == 0 {
                    break;
                }
                body.extend_from_slice(&chunk[..read as usize]);
                if body.len() > 4_000_000 {
                    return Err("ai_structure");
                }
            }
            Ok(Reply {
                status,
                body,
                retry_after,
                request_id,
            })
        }
    }
}

#[cfg(windows)]
pub use windows::post;
#[cfg(not(windows))]
pub fn post(_: &Url, _: Option<&str>, _: &[u8], _: u32) -> Result<Reply, &'static str> {
    Err("ai_network")
}
