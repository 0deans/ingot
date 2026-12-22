pub mod action;
pub mod audit;
pub mod connectivity;
pub mod control;
pub mod discovery;
pub mod grant;
pub mod identity;
pub mod ids;
pub mod lan;
pub mod manager;
pub mod operations;
pub mod pairing;
pub mod policy;
pub mod protocol;
pub mod relay;
pub mod transport;
pub mod trust_store;

pub use action::{ActionCategory, SupportedActions};
pub use audit::{
    AuditClock, AuditConfig, AuditCursor, AuditEntry, AuditError, AuditLog, AuditOutcome,
    AuditPage, AuditRecordInput, AuditState, AuditValidationError, SystemAuditClock,
    AUDIT_FILE_NAME, AUDIT_SCHEMA_VERSION, DEFAULT_AUDIT_MAX_ENTRIES, DEFAULT_AUDIT_PAGE_LIMIT,
    DEFAULT_DENIAL_AGGREGATION_WINDOW_MS, MAX_AUDIT_PAGE_LIMIT,
};
pub use connectivity::{
    ConnectivityMode, ConnectivityPolicy, HostState, HostUnavailableReason, LanBindScope,
};
pub use control::{
    reconcile_events_after_cursor, sanitize_and_truncate_log_line, sanitize_server_display_name,
    CapabilitiesInfo, CatalogCursor, ControlCapability, ControlClientError, ControlPolicyError,
    ControlPolicySnapshot, ControlPolicySource, ControlRequest, ControlRequestEnvelope,
    ControlResponse, ControlResponseEnvelope, ControlResponseResult, CoordinatorPolicySource,
    HostCatalogSource, HostControlChannelHandler, HostOperationService, HostReadError,
    HostServerRecord, HostStreamHub, HostStreamHubConfig, LogDrainItem, LogStreamUpdate,
    LogSubscriptionHandle, LogsSubscription, MetricsStreamUpdate, MetricsSubscription,
    MetricsSubscriptionHandle, PeerSubscriptionLease, QueuedLogLine, RemoteControlClient,
    RemoteLogSeverity, RemoteServerStatus, RemoteWireError, RequestId, ServerMetrics,
    ServerSummary, ServersPage, StatusStreamUpdate, StatusSubscription, StatusSubscriptionHandle,
    StreamClientAction, StreamClientControl, StreamEvent, StreamFrameEnvelope,
    SubscriptionBaseline, SubscriptionId, WireGrantRevision, CONTROL_PROTOCOL_VERSION,
    DEFAULT_CATALOG_PAGE_LIMIT, DEFAULT_CONTROL_DEADLINE_MS, LOG_TRUNCATION_MARKER,
    MAX_CAPABILITIES_COUNT, MAX_CAPABILITY_NAME_LEN, MAX_CATALOG_PAGE_LIMIT,
    MAX_CONTROL_DEADLINE_MS, MAX_CURSOR_LEN, MAX_REQUEST_ID_LEN, MAX_SERVER_DISPLAY_NAME_LEN,
    MAX_SUBSCRIPTION_ID_LEN,
};
pub use discovery::{
    DiscoveryError, DiscoveryMessage, LanDiscoveryConfig, LanDiscoveryMode, LanDiscoveryService,
    DEFAULT_DISCOVERY_PROBE_TIMEOUT, LAN_DISCOVERY_MULTICAST_ADDR, LAN_DISCOVERY_PORT,
    LAN_DISCOVERY_PROTOCOL_VERSION, MAX_DISCOVERY_DATAGRAM_BYTES, MAX_DISCOVERY_LISTEN_PORTS,
};
pub use grant::GrantLevel;
pub use identity::{
    endpoint_id_to_peer_id, is_os_vault_supported, DeviceSeed, ExpectedTrustIdentity,
    IdentityAdapterError, IdentityKeyError, IdentityKeyProvider, IdentityLoadOutcome,
    IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError, IrohIdentityKeyProvider,
    LocalIdentityStatus, OsIdentitySecretStore, TrustPresence, REMOTE_IDENTITY_ENTRY,
    REMOTE_IDENTITY_SERVICE,
};
pub use ids::{PeerId, PeerIdError, ServerId, ServerIdError};
pub use lan::{
    enumerate_local_lan_ips, filter_addrs_for_scope, is_addr_allowed_for_scope,
    is_lan_or_loopback_ip, is_private_lan_ip, LocalLanInterface,
};
pub use manager::{
    CancelToken, ControlChannelHandler, DefaultControlChannelHandler, DefaultPairingChannelHandler,
    OutboundSessionHandle, PairingChannelHandler, RemoteError, RemoteManager,
    RemoteRuntimeSnapshot, SessionContext, SessionId, SessionIdError, CLOSE_CAPACITY_EXCEEDED,
    CLOSE_HOST_DISABLED, CLOSE_INVALID_FRAMING, CLOSE_PAIRING_INACTIVE, CLOSE_SESSION_RETIRED,
    CLOSE_UNKNOWN_PEER, CLOSE_UNSUPPORTED_ALPN,
};
pub use operations::{
    compute_payload_fingerprint, verify_payload_fingerprint, EffectExecutionContext,
    EffectFailureKind, EffectOutcome, MutationAction, MutationValidationError,
    NoopOperationLifecycleHook, OperationClock, OperationConfig, OperationCoordinator,
    OperationEffectExecutor, OperationError, OperationHmacKey, OperationId, OperationIdError,
    OperationLifecycleHook, OperationOutcomeDetail, OperationRng, OperationSnapshot,
    OperationStatus, OperationStore, OperationStoreError, OperationStoreState, OperationTicket,
    PayloadFingerprint, PersistedOperationPhase, PersistedOperationRecord, PlayerAdminVerb,
    PreStartAuthCheck, ReconciliationResolution, SubmitOperationRequest, SystemOperationClock,
    SystemOperationRng, ValidatedConsoleCommand, ValidatedPlayerTarget, DEFAULT_MAX_CLOCK_SKEW_MS,
    DEFAULT_MAX_RETAINED_OPERATIONS, DEFAULT_OPERATION_TTL_MS, OPERATIONS_FILE_NAME,
    OPERATIONS_SCHEMA_VERSION,
};
pub use pairing::{
    export_pairing_channel_binding, DerivedPairingKeys, InvitationParseError, InvitationSecret,
    PairingAttemptSnapshot, PairingAttemptState, PairingClock, PairingConfig, PairingCoordinator,
    PairingCryptoError, PairingError, PairingInvitation, PairingRateLimitConfig, PairingRng,
    PairingRole, PairingStartResult, PairingWireMessage, SystemPairingClock, SystemRandomRng,
    WirePairingErrorCode, PAIRING_EXPORTER_CONTEXT, PAIRING_EXPORTER_LABEL,
    PAIRING_PROTOCOL_VERSION, PAIRING_TTL_MS,
};
pub use policy::{authorize, AuthorizationRequest, Decision, DenyReason, TrustPolicy};
pub use protocol::{
    read_bounded_frame, read_bounded_frame_opt, write_bounded_frame, FrameError, RemoteProtocol,
    UnsupportedAlpnError, CONTROL_ALPN, DEFAULT_CONNECT_TIMEOUT, DEFAULT_HANDSHAKE_TIMEOUT,
    DEFAULT_SHUTDOWN_TIMEOUT, MAX_COMMAND_BYTES, MAX_CONNECTED_PEERS, MAX_FRAME_BYTES,
    MAX_LOG_LINE_BYTES, MAX_LOG_QUEUE_LINES, MAX_PENDING_HANDSHAKES, MAX_SUBSCRIPTIONS_PER_PEER,
    PAIRING_ALPN,
};
pub use relay::{
    CustomRelayError, CustomRelayUrl, ReconnectBackoff, ReconnectBackoffConfig, RelayPolicy,
    DEFAULT_MAX_RECONNECT_ATTEMPTS, DEFAULT_RECONNECT_INITIAL_DELAY, DEFAULT_RECONNECT_JITTER_BPS,
    DEFAULT_RECONNECT_MAX_DELAY, DEFAULT_RELAY_URL, MAX_CUSTOM_RELAY_URL_LEN,
};
pub use transport::{
    BoxFuture, ConnectionPathKind, IncomingConnection, IrohTransport, PeerDialTarget,
    PendingIncoming, RemoteBiStream, RemoteClientEndpoint, RemoteConnection, RemoteHostEndpoint,
    RemoteRecvStream, RemoteSendStream, RemoteTransport, TransportError,
};
pub use trust_store::{
    CoordinatorError, DenyJournal, DenyMarker, GrantRevision, IdentityAndTrustStatus,
    LocalTrustStorage, PairedPeerRecord, PendingPairingRecord, RemoteTrustCoordinator,
    RemoteTrustPaths, StagedTempFile, TrustLoadOutcome, TrustState, TrustStorageBackend,
    TrustStore, TrustStoreError, TrustValidationError, VerifiedLocalIdentity,
    DENY_JOURNAL_FILE_NAME, DENY_JOURNAL_SCHEMA_VERSION, MAX_PEER_ADDRS, REMOTE_DIR_NAME,
    TRUST_FILE_NAME, TRUST_SCHEMA_VERSION,
};
