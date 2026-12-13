use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Handle to a uniquely named temporary file staged in the destination's directory.
///
/// Uncommitted files are automatically deleted on drop so interrupted writes leave
/// no dangling temporary files behind.
pub struct StagedTempFile {
    file: Option<File>,
    path: PathBuf,
    committed: bool,
}

impl StagedTempFile {
    pub fn from_parts(file: File, path: PathBuf) -> Self {
        Self {
            file: Some(file),
            path,
            committed: false,
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn file_mut(&mut self) -> io::Result<&mut File> {
        self.file.as_mut().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "staged file handle was already closed",
            )
        })
    }

    pub fn close_file(&mut self) {
        self.file = None;
    }

    pub fn mark_committed(mut self) -> PathBuf {
        self.file = None;
        self.committed = true;
        self.path.clone()
    }
}

impl Drop for StagedTempFile {
    fn drop(&mut self) {
        if !self.committed {
            self.file = None;
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Injectable filesystem boundary enabling deterministic fault injection during atomic writes.
pub trait TrustStorageBackend: Send + Sync {
    fn read_file(&self, path: &Path) -> io::Result<Option<Vec<u8>>>;
    fn remove_file(&self, path: &Path) -> io::Result<()>;
    fn ensure_dir(&self, dir: &Path) -> io::Result<()>;
    fn stage_temp(&self, parent: &Path, target_name: &str) -> io::Result<StagedTempFile>;
    fn write_staged(&self, staged: &mut StagedTempFile, bytes: &[u8]) -> io::Result<()>;
    fn flush_staged(&self, staged: &mut StagedTempFile) -> io::Result<()>;
    fn replace_staged(&self, staged: StagedTempFile, destination: &Path) -> io::Result<()>;
}

/// Production filesystem backend using exclusive temp-file creation, `sync_all`, and atomic rename.
#[derive(Debug, Default, Clone, Copy)]
pub struct LocalTrustStorage;

impl TrustStorageBackend for LocalTrustStorage {
    fn read_file(&self, path: &Path) -> io::Result<Option<Vec<u8>>> {
        match fs::read(path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    fn ensure_dir(&self, dir: &Path) -> io::Result<()> {
        fs::create_dir_all(dir)
    }

    fn stage_temp(&self, parent: &Path, target_name: &str) -> io::Result<StagedTempFile> {
        let pid = std::process::id();
        for _ in 0..64 {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let candidate = parent.join(format!(".{target_name}.{pid}.{seq}.tmp"));
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(file) => return Ok(StagedTempFile::from_parts(file, candidate)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "unable to allocate unique staged temp file",
        ))
    }

    fn write_staged(&self, staged: &mut StagedTempFile, bytes: &[u8]) -> io::Result<()> {
        staged.file_mut()?.write_all(bytes)
    }

    fn flush_staged(&self, staged: &mut StagedTempFile) -> io::Result<()> {
        staged.file_mut()?.sync_all()?;
        // Close the open handle before rename so Windows file replacement succeeds reliably.
        staged.close_file();
        Ok(())
    }

    fn replace_staged(&self, staged: StagedTempFile, destination: &Path) -> io::Result<()> {
        let staged_path = staged.path().to_path_buf();
        fs::rename(&staged_path, destination)?;
        let _ = staged.mark_committed();
        #[cfg(unix)]
        if let Some(parent) = destination.parent() {
            fs::File::open(parent)?.sync_all()?;
        }
        Ok(())
    }
}
