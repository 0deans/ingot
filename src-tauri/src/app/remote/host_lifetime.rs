use ingot_remote::{HostState, HostUnavailableReason};
use std::net::{IpAddr, SocketAddr};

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
