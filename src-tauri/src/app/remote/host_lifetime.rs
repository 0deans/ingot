use ingot_remote::transport::HostRelayStatus;
use ingot_remote::{HostState, HostUnavailableReason};
use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum HostCheck {
    LauncherChanged,
    Periodic,
}

#[derive(Default)]
pub(super) struct RelayRecovery {
    retry_at: Option<Instant>,
}

impl RelayRecovery {
    pub(super) fn should_refresh(
        &mut self,
        status: Option<HostRelayStatus>,
        check: HostCheck,
        now: Instant,
    ) -> bool {
        match status {
            Some(HostRelayStatus::Connected) => {
                self.retry_at = None;
                // A half-open relay socket may still look connected during an activity change.
                return check == HostCheck::LauncherChanged;
            }
            Some(HostRelayStatus::Offline) => {}
            None | Some(HostRelayStatus::Rejected) => {
                self.retry_at = None;
                return false;
            }
        }
        let due = self.retry_at.get_or_insert(now + Duration::from_secs(15));
        if check == HostCheck::Periodic && now < *due {
            return false;
        }
        // Give iroh's own reconnect loop time to recover during an extended outage.
        self.retry_at = Some(now + Duration::from_secs(60));
        true
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ListenerHealth {
    Listening,
    NetworkChanged,
    Rebind,
    Unavailable,
}

pub(super) fn lan_health(bound: &[SocketAddr], active: &[IpAddr]) -> ListenerHealth {
    if active.is_empty() {
        return ListenerHealth::Unavailable;
    }
    if bound.iter().any(|address| active.contains(&address.ip())) {
        return ListenerHealth::Listening;
    }
    ListenerHealth::NetworkChanged
}

pub(super) fn listener_health(state: HostState, accepting: bool) -> ListenerHealth {
    match state {
        HostState::Listening if accepting => ListenerHealth::Listening,
        HostState::Listening
        | HostState::Unavailable(HostUnavailableReason::EndpointBindFailed) => {
            ListenerHealth::Rebind
        }
        HostState::Disabled | HostState::Starting | HostState::Unavailable(_) => {
            ListenerHealth::Unavailable
        }
    }
}

#[derive(Default)]
pub(crate) struct LauncherLifetime {
    detached: bool,
}

impl LauncherLifetime {
    pub(super) fn retain_host(&mut self, requested: bool, quitting: bool) -> bool {
        self.detached = requested && !quitting;
        self.detached
    }

    pub(super) fn needs_window(&self) -> bool {
        self.detached
    }

    pub(super) fn attached(&mut self) {
        self.detached = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_relay_refresh_is_bounded_and_respects_rejections() {
        use HostCheck::*;
        use HostRelayStatus::*;
        let mut recovery = RelayRecovery::default();
        let now = Instant::now();
        let later = |seconds| now + Duration::from_secs(seconds);
        assert!(!recovery.should_refresh(None, LauncherChanged, now));
        assert!(!recovery.should_refresh(Some(Connected), Periodic, now));
        assert!(recovery.should_refresh(Some(Connected), LauncherChanged, now));
        assert!(!recovery.should_refresh(Some(Offline), Periodic, now));
        assert!(!recovery.should_refresh(Some(Offline), Periodic, later(14)));
        assert!(recovery.should_refresh(Some(Offline), Periodic, later(15)));
        assert!(!recovery.should_refresh(Some(Offline), Periodic, later(30)));
        assert!(recovery.should_refresh(Some(Offline), Periodic, later(75)));
        assert!(!recovery.should_refresh(Some(Rejected), LauncherChanged, later(80)));
        assert!(recovery.should_refresh(Some(Offline), LauncherChanged, later(85)));
    }

    #[test]
    fn local_host_waits_for_wifi_and_rebinds_after_address_change() {
        let local = SocketAddr::from(([127, 0, 0, 1], 4300));
        let wifi = SocketAddr::from(([192, 168, 1, 25], 4350));
        let new_ip = IpAddr::from([192, 168, 1, 42]);
        assert_eq!(lan_health(&[local], &[]), ListenerHealth::Unavailable);
        assert_eq!(
            lan_health(&[local], &[wifi.ip()]),
            ListenerHealth::NetworkChanged
        );
        assert_eq!(
            lan_health(&[wifi], &[wifi.ip(), new_ip]),
            ListenerHealth::Listening
        );
        assert_eq!(
            lan_health(&[wifi], &[new_ip]),
            ListenerHealth::NetworkChanged
        );
    }

    #[test]
    fn only_unexpected_listener_loss_rebinds() {
        use HostUnavailableReason::*;
        assert_eq!(
            listener_health(HostState::Listening, true),
            ListenerHealth::Listening
        );
        assert_eq!(
            listener_health(HostState::Listening, false),
            ListenerHealth::Rebind
        );
        assert_eq!(
            listener_health(HostState::Unavailable(EndpointBindFailed), false),
            ListenerHealth::Rebind
        );
        for state in [
            HostState::Disabled,
            HostState::Starting,
            HostState::Unavailable(InboundAccessHalted),
            HostState::Unavailable(TrustStoreCorruptOrUnavailable),
            HostState::Unavailable(IdentityKeyMismatch),
        ] {
            assert_eq!(listener_health(state, false), ListenerHealth::Unavailable);
        }
    }

    #[test]
    fn swipe_and_reopen_can_repeat_without_blocking_explicit_quit() {
        let mut launcher = LauncherLifetime::default();
        assert!(!launcher.needs_window());
        assert!(!launcher.retain_host(false, false));
        for _ in 0..2 {
            assert!(launcher.retain_host(true, false));
            assert!(launcher.needs_window());
            launcher.attached();
            assert!(!launcher.needs_window());
        }
        assert!(!launcher.retain_host(true, true));
        assert!(!launcher.needs_window());
    }
}
