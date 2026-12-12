use std::sync::atomic::AtomicBool;
use url::Url;

pub struct Reply {
    pub status: u32,
    pub body: Vec<u8>,
    pub retry_after: Option<u64>,
    pub request_id: Option<String>,
}

#[cfg(windows)]
mod windows {
    use super::{AtomicBool, Reply, Url};
    use std::{
        cell::UnsafeCell,
        ffi::c_void,
        ptr, slice,
        sync::{
            Arc,
            atomic::Ordering,
            mpsc::{self, Receiver, RecvTimeoutError, Sender},
        },
        time::{Duration, Instant},
    };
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
        error_code(unsafe { GetLastError() })
    }

    fn error_code(code: u32) -> &'static str {
        match code {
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

    struct Request {
        handle: Handle,
        _connection: Handle,
        _session: Handle,
    }

    fn headers(secret: Option<&str>, stream: bool) -> Result<Vec<u16>, &'static str> {
        let mut headers = if stream {
            "Content-Type: application/json\r\nAccept: text/event-stream, application/json\r\n"
                .to_owned()
        } else {
            "Content-Type: application/json\r\nAccept: application/json\r\n".to_owned()
        };
        if let Some(secret) = secret {
            if !secret.bytes().all(|b| (33..=126).contains(&b)) {
                return Err("ai_credentials");
            }
            headers.push_str("Authorization: Bearer ");
            headers.push_str(secret);
            headers.push_str("\r\n");
        }
        Ok(wide(&headers))
    }

    fn open(url: &Url, timeout: u32, asynchronous: bool) -> Result<Request, &'static str> {
        let agent = wide(if asynchronous {
            concat!("EnglishReader/", env!("CARGO_PKG_VERSION"))
        } else {
            "EnglishReader/0.5"
        });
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
        unsafe {
            let session = Handle::checked(WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_NO_PROXY,
                ptr::null(),
                ptr::null(),
                if asynchronous { WINHTTP_FLAG_ASYNC } else { 0 },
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
            Ok(Request {
                handle: request,
                _connection: connection,
                _session: session,
            })
        }
    }

    fn reply(request: &Handle) -> Result<Reply, &'static str> {
        unsafe {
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
            let retry_after = header(request, WINHTTP_QUERY_RETRY_AFTER, ptr::null())
                .and_then(|value| retry_after(&value));
            let correlation = wide("x-request-id");
            let request_id =
                header(request, WINHTTP_QUERY_CUSTOM, correlation.as_ptr()).filter(|value| {
                    value.len() <= 96
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                });
            Ok(Reply {
                status,
                body: Vec::new(),
                retry_after,
                request_id,
            })
        }
    }

    pub fn post(
        url: &Url,
        secret: Option<&str>,
        body: &[u8],
        timeout: u32,
    ) -> Result<Reply, &'static str> {
        let start = Instant::now();
        let headers = headers(secret, false)?;
        let session = open(url, timeout, false)?;
        let request = &session.handle;
        let size = u32::try_from(body.len()).map_err(|_| "ai_context")?;
        unsafe {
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
            let mut reply = reply(request)?;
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
                reply.body.extend_from_slice(&chunk[..read as usize]);
                if reply.body.len() > 4_000_000 {
                    return Err("ai_structure");
                }
            }
            Ok(reply)
        }
    }

    enum Event {
        Ready,
        Available(u32),
        Read(usize),
        Error(u32),
    }

    struct Context {
        events: Sender<Event>,
        upload: Vec<u8>,
        headers: Vec<u16>,
        buffer: UnsafeCell<[u8; 8192]>,
    }

    // Only WinHTTP and this request's worker access the receive buffer. The worker
    // waits for READ_COMPLETE before reading it or submitting another operation.
    unsafe impl Sync for Context {}

    unsafe extern "system" fn completed(
        _: *mut c_void,
        context: usize,
        status: u32,
        info: *mut c_void,
        size: u32,
    ) {
        if context == 0 {
            return;
        }
        let raw = context as *const Context;
        if status == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING {
            // WinHTTP guarantees this is the last callback for this request.
            unsafe {
                drop(Arc::from_raw(raw));
            }
            return;
        }
        let event = match status {
            WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE
            | WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE => Event::Ready,
            WINHTTP_CALLBACK_STATUS_DATA_AVAILABLE => {
                Event::Available(unsafe { info.cast::<u32>().read_unaligned() })
            }
            WINHTTP_CALLBACK_STATUS_READ_COMPLETE => Event::Read(size as usize),
            WINHTTP_CALLBACK_STATUS_REQUEST_ERROR => Event::Error(
                unsafe { info.cast::<WINHTTP_ASYNC_RESULT>().read_unaligned() }.dwError,
            ),
            _ => return,
        };
        let _ = unsafe { &*raw }.events.send(event);
    }

    fn wait(
        events: &Receiver<Event>,
        cancelled: &AtomicBool,
        deadline: Instant,
    ) -> Result<Event, &'static str> {
        loop {
            if cancelled.load(Ordering::Acquire) {
                return Err("chat_stopped");
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("ai_timeout");
            }
            match events.recv_timeout(left.min(Duration::from_millis(25))) {
                Ok(Event::Error(code)) => return Err(error_code(code)),
                Ok(event) => return Ok(event),
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err("ai_network"),
            }
        }
    }

    pub fn streaming(
        url: &Url,
        secret: Option<&str>,
        upload: Vec<u8>,
        timeout: u32,
        cancelled: &AtomicBool,
        mut consume: impl FnMut(&[u8]) -> Result<(), &'static str>,
    ) -> Result<Reply, &'static str> {
        let deadline = Instant::now() + Duration::from_secs(u64::from(timeout));
        let (sender, events) = mpsc::channel();
        let context = Arc::new(Context {
            events: sender,
            upload,
            headers: headers(secret, true)?,
            buffer: UnsafeCell::new([0; 8192]),
        });
        let session = open(url, timeout, true)?;
        let request = &session.handle;
        let size = u32::try_from(context.upload.len()).map_err(|_| "ai_context")?;
        if cancelled.load(Ordering::Acquire) {
            return Err("chat_stopped");
        }
        let retained = Arc::into_raw(Arc::clone(&context)) as usize;
        unsafe {
            if WinHttpSetOption(
                request.0,
                WINHTTP_OPTION_CONTEXT_VALUE,
                (&retained as *const usize).cast(),
                size_of::<usize>() as u32,
            ) == 0
            {
                drop(Arc::from_raw(retained as *const Context));
                return Err(last_error());
            }
            let prior = WinHttpSetStatusCallback(
                request.0,
                Some(completed),
                WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE
                    | WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE
                    | WINHTTP_CALLBACK_STATUS_DATA_AVAILABLE
                    | WINHTTP_CALLBACK_STATUS_READ_COMPLETE
                    | WINHTTP_CALLBACK_STATUS_REQUEST_ERROR
                    | WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING,
                0,
            );
            if prior.is_some_and(|callback| callback as usize == usize::MAX) {
                drop(Arc::from_raw(retained as *const Context));
                return Err(last_error());
            }
            if WinHttpSendRequest(
                request.0,
                context.headers.as_ptr(),
                (context.headers.len() - 1) as u32,
                context.upload.as_ptr().cast(),
                size,
                size,
                retained,
            ) == 0
            {
                return Err(last_error());
            }
            if !matches!(wait(&events, cancelled, deadline)?, Event::Ready)
                || WinHttpReceiveResponse(request.0, ptr::null_mut()) == 0
            {
                return Err(last_error());
            }
            if !matches!(wait(&events, cancelled, deadline)?, Event::Ready) {
                return Err("ai_network");
            }
            let mut reply = reply(request)?;
            let stream = (200..300).contains(&reply.status)
                && header(request, WINHTTP_QUERY_CONTENT_TYPE, ptr::null()).is_some_and(
                    |content| {
                        content.split(';').next().is_some_and(|value| {
                            value.trim().eq_ignore_ascii_case("text/event-stream")
                        })
                    },
                );
            let mut total = 0;
            loop {
                if WinHttpQueryDataAvailable(request.0, ptr::null_mut()) == 0 {
                    return Err(last_error());
                }
                let Event::Available(available) = wait(&events, cancelled, deadline)? else {
                    return Err("ai_network");
                };
                if available == 0 {
                    break;
                }
                let pointer = context.buffer.get().cast::<u8>();
                if WinHttpReadData(
                    request.0,
                    pointer.cast(),
                    available.min(8192),
                    ptr::null_mut(),
                ) == 0
                {
                    return Err(last_error());
                }
                let Event::Read(size) = wait(&events, cancelled, deadline)? else {
                    return Err("ai_network");
                };
                if size == 0 {
                    break;
                }
                // The READ_COMPLETE callback releases the buffer before notifying this worker.
                let bytes = slice::from_raw_parts(pointer, size);
                total += size;
                if total > 8_000_000 {
                    return Err("chat_response");
                }
                if stream {
                    consume(bytes)?;
                } else {
                    reply.body.extend_from_slice(bytes);
                }
            }
            Ok(reply)
        }
    }
}

#[cfg(windows)]
pub use windows::{post, streaming};
#[cfg(not(windows))]
pub fn post(_: &Url, _: Option<&str>, _: &[u8], _: u32) -> Result<Reply, &'static str> {
    Err("ai_network")
}

#[cfg(not(windows))]
pub fn streaming(
    _: &Url,
    _: Option<&str>,
    _: Vec<u8>,
    _: u32,
    _: &AtomicBool,
    _: impl FnMut(&[u8]) -> Result<(), &'static str>,
) -> Result<Reply, &'static str> {
    Err("ai_network")
}
