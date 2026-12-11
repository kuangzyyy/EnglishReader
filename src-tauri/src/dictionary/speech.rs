use super::morphology::normalize;
use crate::error::AppError;
use serde::Deserialize;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Voice {
    Gb,
    Us,
}

impl Voice {
    fn locale(self) -> &'static str {
        match self {
            Self::Gb => "en-gb",
            Self::Us => "en-us",
        }
    }

    fn file(self) -> &'static str {
        match self {
            Self::Gb => "en",
            Self::Us => "en-US",
        }
    }
}

pub fn synthesize(root: &Path, word: &str, voice: Voice) -> Result<Vec<u8>, AppError> {
    normalize(word).ok_or(AppError::InvalidWord)?;
    synthesize_wav(
        root,
        &word.split_whitespace().collect::<Vec<_>>().join(" "),
        voice,
    )
    .map_err(|error| AppError::Pronunciation(error.to_string()))
}

fn synthesize_wav(root: &Path, word: &str, voice: Voice) -> std::io::Result<Vec<u8>> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    if !root
        .join("espeak-ng-data/lang/gmw")
        .join(voice.file())
        .is_file()
    {
        return Err(std::io::Error::other(format!(
            "{} voice is missing",
            voice.locale()
        )));
    }
    let mut engine = Command::new(root.join("espeak-ng.exe"));
    engine
        .current_dir(root)
        .args([
            "--path=.",
            "-v",
            voice.locale(),
            "-s",
            "153",
            "-b",
            "1",
            "--stdout",
            "--stdin",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    engine.creation_flags(0x08000000);
    let mut child = engine.spawn()?;
    let written = child
        .stdin
        .take()
        .ok_or_else(|| std::io::Error::other("no synthesizer input"))
        .and_then(|mut stdin| stdin.write_all(word.as_bytes()));
    let result = child.wait_with_output()?;
    written?;
    if !result.status.success() {
        return Err(std::io::Error::other(format!(
            "{} voice exited with {}",
            voice.locale(),
            result.status
        )));
    }
    let mut bytes = result.stdout;
    if bytes.len() <= 44
        || bytes.len() > 2_000_000
        || !bytes.starts_with(b"RIFF")
        || &bytes[8..16] != b"WAVEfmt "
        || &bytes[36..40] != b"data"
    {
        return Err(std::io::Error::other("invalid synthesized WAV"));
    }
    // eSpeak writes streaming length sentinels. A complete in-memory WAV has exact lengths.
    let length = bytes.len() as u32;
    bytes[4..8].copy_from_slice(&(length - 8).to_le_bytes());
    bytes[40..44].copy_from_slice(&(length - 44).to_le_bytes());
    Ok(bytes)
}
