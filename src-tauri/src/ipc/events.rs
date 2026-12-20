//! All frontend notifications share one explicit, event-only namespace.
use crate::ipc::remote::{RemoteConnectionChangedEvent, RemotePairingAttempt, RemoteStreamEvent};
use crate::running::{LeftoverServer, QuitRequest};
use crate::system::MemorySettings;
use ingot_artifacts::crash::VersionChangeCrash;
use ingot_minecraft::launcher::{InstanceStatusEvent, LaunchProgressEvent};
use ingot_minecraft::logs::{InstanceCrashEvent, InstanceLogBatchEvent, InstanceLogEvent};
use ingot_server::{ServerCrashEvent, ServerLogEvent, ServerStatusEvent};

#[taurpc::procedures(path = "events")]
pub(crate) trait EventsApi {
    /// The first start after a version change crashed
    #[taurpc(event)]
    async fn on_version_change_crash(event: VersionChangeCrash);

    /// Closing Ingot was asked for while servers run: the user picks what happens
    #[taurpc(event)]
    async fn on_quit_requested(event: QuitRequest);

    /// A start ran into servers left running from before Ingot closed
    #[taurpc(event)]
    async fn on_leftover_servers(servers: Vec<LeftoverServer>);

    #[taurpc(event)]
    async fn on_memory_changed(settings: MemorySettings);

    #[taurpc(event)]
    async fn on_instance_status_changed(event: InstanceStatusEvent);

    #[taurpc(event)]
    async fn on_instance_log(event: InstanceLogEvent);

    #[taurpc(event)]
    async fn on_instance_log_batch(event: InstanceLogBatchEvent);

    #[taurpc(event)]
    async fn on_instance_crash(event: InstanceCrashEvent);

    #[taurpc(event)]
    async fn on_launch_progress(event: LaunchProgressEvent);

    #[taurpc(event)]
    async fn on_server_log(event: ServerLogEvent);

    #[taurpc(event)]
    async fn on_server_crash(event: ServerCrashEvent);

    #[taurpc(event)]
    async fn on_server_status_changed(event: ServerStatusEvent);

    #[taurpc(event)]
    async fn on_remote_pairing_changed(event: RemotePairingAttempt);

    #[taurpc(event)]
    async fn on_remote_connection_changed(event: RemoteConnectionChangedEvent);

    #[taurpc(event)]
    async fn on_remote_stream_event(event: RemoteStreamEvent);
}

#[derive(Clone)]
pub(crate) struct EventsApiImpl;

#[taurpc::resolvers]
impl EventsApi for EventsApiImpl {}
