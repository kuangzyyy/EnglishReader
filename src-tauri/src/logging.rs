use std::{fs, io, path::Path};
use tracing::level_filters::LevelFilter;
use tracing_appender::rolling::{Builder, Rotation};
use tracing_subscriber::fmt::writer::MakeWriterExt;

pub fn init(directory: &Path) {
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_max_level(LevelFilter::INFO);

    let appender = fs::create_dir_all(directory).and_then(|()| {
        Builder::new()
            .rotation(Rotation::DAILY)
            .filename_prefix("englishreader")
            .filename_suffix("log")
            .max_log_files(7)
            .build(directory)
            .map_err(io::Error::other)
    });

    match appender {
        Ok(file) => subscriber.with_writer(file.and(io::stderr)).init(),
        Err(error) => {
            subscriber.with_writer(io::stderr).init();
            tracing::warn!(%error, "could not open application log directory");
        }
    }
}
