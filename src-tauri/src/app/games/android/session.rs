use super::android_error;
use super::status::HorizonAndroidLaunchState;
use ingot_minecraft::launcher::models::LaunchError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::app::games) enum AndroidLaunchChannel {
    Horizon,
    Java,
}

impl AndroidLaunchChannel {
    pub(in crate::app::games) const fn dir_name(self) -> &'static str {
        match self {
            Self::Horizon => "horizon-launch",
            Self::Java => "java-launch",
        }
    }

    const fn label(self) -> &'static str {
        match self {
            Self::Horizon => "Horizon Android",
            Self::Java => "Java Android",
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveHorizonAndroidSession {
    ticket: String,
    instance_id: String,
    pid: u32,
}

#[derive(Serialize)]
struct HorizonAndroidRequest<'a> {
    schema: u32,
    arguments: &'a [String],
    log_path: String,
}

pub(in crate::app::games) struct HorizonAndroidSessionFiles {
    channel: AndroidLaunchChannel,
    ticket: String,
    request_path: PathBuf,
    status_path: PathBuf,
    stop_path: PathBuf,
    log_path: PathBuf,
    instance_path: PathBuf,
}

impl HorizonAndroidSessionFiles {
    pub(in crate::app::games) fn create(
        data_dir: &Path,
        instance_id: &str,
        arguments: &[String],
    ) -> Result<Self, LaunchError> {
        let request = HorizonAndroidRequest {
            schema: 1,
            arguments,
            log_path: String::new(),
        };
        let session = Self::allocate(data_dir, AndroidLaunchChannel::Horizon, instance_id)?;
        let request = HorizonAndroidRequest {
            schema: request.schema,
            arguments: request.arguments,
            log_path: session.log_path.to_string_lossy().into_owned(),
        };
        session.write_request(&request)?;
        Ok(session)
    }

    pub(in crate::app::games) fn create_with_payload<T: Serialize>(
        data_dir: &Path,
        channel: AndroidLaunchChannel,
        instance_id: &str,
        build_payload: impl FnOnce(&Path) -> T,
    ) -> Result<Self, LaunchError> {
        let session = Self::allocate(data_dir, channel, instance_id)?;
        let payload = build_payload(&session.log_path);
        session.write_request(&payload)?;
        Ok(session)
    }

    fn allocate(
        data_dir: &Path,
        channel: AndroidLaunchChannel,
        instance_id: &str,
    ) -> Result<Self, LaunchError> {
        let instance_component = validate_file_component(instance_id, channel)?;
        let ticket = uuid::Uuid::new_v4().to_string();
        let directory = data_dir.join(channel.dir_name());
        std::fs::create_dir_all(&directory)?;

        let session = Self {
            channel,
            request_path: directory.join(format!("{ticket}.json")),
            status_path: directory.join(format!("{ticket}.status.json")),
            stop_path: directory.join(format!("{ticket}.stop")),
            log_path: directory.join(format!("{ticket}.log")),
            instance_path: directory.join(format!("{instance_component}.active.json")),
            ticket,
        };

        remove_if_present(&session.status_path)?;
        remove_if_present(&session.stop_path)?;
        remove_if_present(&session.log_path)?;
        Ok(session)
    }

    fn write_request<T: Serialize>(&self, payload: &T) -> Result<(), LaunchError> {
        write_json_atomically(&self.request_path, payload, self.channel, true)?;
        std::fs::File::create(&self.log_path)?;
        Ok(())
    }

    pub(in crate::app::games) fn write_stop_request(&self) -> Result<(), LaunchError> {
        std::fs::write(&self.stop_path, b"stop")?;
        Ok(())
    }

    pub(in crate::app::games) fn record_active_session(
        &self,
        instance_id: &str,
        pid: u32,
    ) -> Result<(), LaunchError> {
        let record = ActiveHorizonAndroidSession {
            ticket: self.ticket.clone(),
            instance_id: instance_id.to_owned(),
            pid,
        };
        write_json_atomically(&self.instance_path, &record, self.channel, false)
    }

    pub(in crate::app::games) fn ticket(&self) -> &str {
        &self.ticket
    }

    pub(in crate::app::games) fn log_path(&self) -> &Path {
        &self.log_path
    }

    pub(in crate::app::games) fn read_status(
        &self,
    ) -> Result<Option<HorizonAndroidLaunchState>, LaunchError> {
        match std::fs::read(&self.status_path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|error| {
                android_error(format!(
                    "Invalid {} launch status: {error}",
                    self.channel.label()
                ))
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub(in crate::app::games) fn cleanup_for(&self, instance_id: &str, pid: u32) {
        if let Ok(bytes) = std::fs::read(&self.instance_path) {
            if let Ok(record) = serde_json::from_slice::<ActiveHorizonAndroidSession>(&bytes) {
                if record.instance_id == instance_id && record.pid == pid {
                    let _ = std::fs::remove_file(&self.instance_path);
                }
            }
        }
        self.cleanup_terminal();
    }

    pub(in crate::app::games) fn cleanup_terminal(&self) {
        for path in [
            &self.request_path,
            &self.status_path,
            &self.stop_path,
            &self.log_path,
        ] {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub(in crate::app::games) fn request_stop<R: Runtime>(
    app: &AppHandle<R>,
    instance_id: &str,
    expected_pid: Option<u32>,
) -> Result<bool, LaunchError> {
    if request_stop_for_channel(
        app,
        AndroidLaunchChannel::Horizon,
        instance_id,
        expected_pid,
    )? {
        return Ok(true);
    }
    request_stop_for_channel(app, AndroidLaunchChannel::Java, instance_id, expected_pid)
}

fn request_stop_for_channel<R: Runtime>(
    app: &AppHandle<R>,
    channel: AndroidLaunchChannel,
    instance_id: &str,
    expected_pid: Option<u32>,
) -> Result<bool, LaunchError> {
    let instance_component = validate_file_component(instance_id, channel)?;
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| LaunchError::AppDataDir(std::io::Error::other(error)))?;
    let launch_dir = data_dir.join(channel.dir_name());
    let session_path = launch_dir.join(format!("{instance_component}.active.json"));
    let bytes = match std::fs::read(&session_path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    let record: ActiveHorizonAndroidSession = serde_json::from_slice(&bytes).map_err(|error| {
        android_error(format!(
            "Invalid active {} session record: {error}",
            channel.label()
        ))
    })?;
    if record.instance_id != instance_id
        || expected_pid.is_some_and(|expected| expected != record.pid)
    {
        return Ok(false);
    }
    if uuid::Uuid::parse_str(&record.ticket).is_err() {
        return Err(android_error(format!(
            "Invalid {} session ticket.",
            channel.label()
        )));
    }
    let stop_path = launch_dir.join(format!("{}.stop", record.ticket));
    std::fs::write(stop_path, b"stop")?;
    Ok(true)
}

pub(in crate::app::games) fn cleanup_finished_session<R: Runtime>(
    app: &AppHandle<R>,
    instance_id: &str,
    pid: u32,
) {
    cleanup_finished_session_for_channel(app, AndroidLaunchChannel::Horizon, instance_id, pid);
    cleanup_finished_session_for_channel(app, AndroidLaunchChannel::Java, instance_id, pid);
}

fn cleanup_finished_session_for_channel<R: Runtime>(
    app: &AppHandle<R>,
    channel: AndroidLaunchChannel,
    instance_id: &str,
    pid: u32,
) {
    let Ok(data_dir) = app.path().app_data_dir() else {
        return;
    };
    let Ok(instance_component) = validate_file_component(instance_id, channel) else {
        return;
    };
    let launch_dir = data_dir.join(channel.dir_name());
    let path = launch_dir.join(format!("{instance_component}.active.json"));
    let Ok(bytes) = std::fs::read(&path) else {
        return;
    };
    let Ok(record) = serde_json::from_slice::<ActiveHorizonAndroidSession>(&bytes) else {
        return;
    };
    if record.instance_id == instance_id && record.pid == pid {
        let _ = std::fs::remove_file(path);
        if uuid::Uuid::parse_str(&record.ticket).is_ok() {
            for suffix in ["json", "status.json", "stop", "log"] {
                let _ =
                    std::fs::remove_file(launch_dir.join(format!("{}.{}", record.ticket, suffix)));
            }
        }
    }
}

fn validate_file_component(
    value: &str,
    channel: AndroidLaunchChannel,
) -> Result<&str, LaunchError> {
    if value.is_empty()
        || !value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err(android_error(format!(
            "Invalid {} instance identifier.",
            channel.label()
        )));
    }
    Ok(value)
}

fn remove_if_present(path: &Path) -> Result<(), LaunchError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

fn write_json_atomically<T: Serialize>(
    path: &Path,
    value: &T,
    channel: AndroidLaunchChannel,
    private_mode: bool,
) -> Result<(), LaunchError> {
    let bytes = serde_json::to_vec(value).map_err(|error| {
        android_error(format!(
            "Could not serialize {} session data: {error}",
            channel.label()
        ))
    })?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, bytes)?;
    if private_mode {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = std::fs::Permissions::from_mode(0o600);
            std::fs::set_permissions(&temporary, perms)?;
        }
    }
    std::fs::rename(temporary, path)?;
    Ok(())
}
