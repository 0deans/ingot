use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use if_addrs::IfAddr;

use crate::connectivity::LanBindScope;

/// Enumerated local non-loopback LAN interface address with optional IPv4/IPv6 prefix length.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalLanInterface {
    pub ip: IpAddr,
    pub prefix_len: u8,
    pub scope_id: u32,
}

/// Returns `true` when `ip` is a private or link-local LAN address (excluding loopback).
///
/// Accepts RFC 1918 IPv4 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`),
/// IPv4 link-local (`169.254.0.0/16`), IPv6 ULA (`fc00::/7`), and IPv6 link-local (`fe80::/10`).
/// Rejects loopback, unspecified, multicast, broadcast, RFC 6598 (`100.64.0.0/10`),
/// documentation, benchmark, and public WAN addresses.
pub fn is_private_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_private_lan_ipv4(v4),
        IpAddr::V6(v6) => is_private_lan_ipv6(v6),
    }
}

/// Returns `true` when `ip` is either a loopback address or a private/link-local LAN address.
pub fn is_lan_or_loopback_ip(ip: IpAddr) -> bool {
    ip.is_loopback() || is_private_lan_ip(ip)
}

fn is_private_lan_ipv4(v4: Ipv4Addr) -> bool {
    let octets = v4.octets();
    let is_rfc1918 = octets[0] == 10
        || (octets[0] == 172 && (16..=31).contains(&octets[1]))
        || (octets[0] == 192 && octets[1] == 168);
    let is_link_local = octets[0] == 169 && octets[1] == 254;
    is_rfc1918 || is_link_local
}

fn is_private_lan_ipv6(v6: Ipv6Addr) -> bool {
    let first_segment = v6.segments()[0];
    let is_ula = (first_segment & 0xfe00) == 0xfc00;
    let is_link_local = (first_segment & 0xffc0) == 0xfe80;
    is_ula || is_link_local
}

/// Returns `true` when `addr` is permitted under `scope` (non-zero port, non-unspecified, non-multicast).
pub fn is_addr_allowed_for_scope(addr: SocketAddr, scope: LanBindScope) -> bool {
    if addr.port() == 0 {
        return false;
    }
    let ip = addr.ip();
    if ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    match scope {
        LanBindScope::LoopbackOnly => ip.is_loopback(),
        LanBindScope::LocalInterfaces => is_lan_or_loopback_ip(ip),
    }
}

/// Checks a LAN peer against the currently active interface subnets.
/// Loopback remains available for deterministic local transport tests.
pub(crate) fn is_addr_on_active_lan(addr: SocketAddr, interfaces: &[LocalLanInterface]) -> bool {
    if addr.port() == 0 || addr.ip().is_unspecified() || addr.ip().is_multicast() {
        return false;
    }
    if addr.ip().is_loopback() {
        return true;
    }

    if !is_private_lan_ip(addr.ip()) {
        return false;
    }

    interfaces.iter().any(|interface| {
        if interface.prefix_len == 0 || !is_private_lan_ip(interface.ip) {
            return false;
        }
        if !same_subnet(addr.ip(), interface.ip, interface.prefix_len) {
            return false;
        }
        match addr {
            SocketAddr::V4(_) => true,
            SocketAddr::V6(peer) if is_ipv6_link_local(*peer.ip()) => {
                interface.scope_id != 0 && peer.scope_id() == interface.scope_id
            }
            SocketAddr::V6(peer) => peer.scope_id() == 0,
        }
    })
}

fn same_subnet(peer: IpAddr, local: IpAddr, prefix_len: u8) -> bool {
    match (peer, local) {
        (IpAddr::V4(peer), IpAddr::V4(local)) if prefix_len <= 32 => {
            let mask = if prefix_len == 0 {
                0
            } else {
                u32::MAX << (32 - prefix_len)
            };
            (u32::from(peer) & mask) == (u32::from(local) & mask)
        }
        (IpAddr::V6(peer), IpAddr::V6(local)) if prefix_len <= 128 => {
            let mask = if prefix_len == 0 {
                0
            } else {
                u128::MAX << (128 - prefix_len)
            };
            (u128::from(peer) & mask) == (u128::from(local) & mask)
        }
        _ => false,
    }
}

fn is_ipv6_link_local(ip: Ipv6Addr) -> bool {
    (ip.segments()[0] & 0xffc0) == 0xfe80
}

/// Filters `addrs` strictly to addresses permitted under `scope`, deduplicated while preserving order.
pub fn filter_addrs_for_scope(addrs: &[SocketAddr], scope: LanBindScope) -> Vec<SocketAddr> {
    if scope == LanBindScope::LocalInterfaces {
        let interfaces = enumerate_local_lan_interfaces();
        return filter_addrs_on_active_lan(addrs, &interfaces);
    }
    filter_addrs_by(addrs, |addr| is_addr_allowed_for_scope(addr, scope))
}

pub(crate) fn filter_addrs_on_active_lan(
    addrs: &[SocketAddr],
    interfaces: &[LocalLanInterface],
) -> Vec<SocketAddr> {
    filter_addrs_by(addrs, |addr| is_addr_on_active_lan(addr, interfaces))
}

pub(crate) fn is_addr_allowed_on_current_lan(addr: SocketAddr, scope: LanBindScope) -> bool {
    match scope {
        LanBindScope::LoopbackOnly => is_addr_allowed_for_scope(addr, scope),
        LanBindScope::LocalInterfaces => {
            let interfaces = enumerate_local_lan_interfaces();
            is_addr_on_active_lan(addr, &interfaces)
        }
    }
}

fn filter_addrs_by(
    addrs: &[SocketAddr],
    mut allow: impl FnMut(SocketAddr) -> bool,
) -> Vec<SocketAddr> {
    let mut filtered = Vec::with_capacity(addrs.len());
    let mut seen = HashSet::with_capacity(addrs.len());
    for &addr in addrs {
        if allow(addr) && seen.insert(addr) {
            filtered.push(addr);
        }
    }
    filtered
}

/// Enumerates local non-loopback LAN IP addresses from OS network interfaces,
/// deduplicated and deterministically sorted (prioritizing operational IPv4 RFC 1918 addresses).
pub fn enumerate_local_lan_ips() -> Vec<IpAddr> {
    enumerate_local_lan_interfaces()
        .into_iter()
        .map(|iface| iface.ip)
        .collect()
}

/// Enumerates local non-loopback LAN interfaces with subnet prefix length and scope ID,
/// deduplicated by IP and deterministically sorted (prioritizing IPv4 RFC 1918 addresses).
pub(crate) fn enumerate_local_lan_interfaces() -> Vec<LocalLanInterface> {
    let Ok(ifaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };

    let mut candidates = Vec::new();
    for iface in ifaces {
        if !iface.is_oper_up() || iface.is_p2p() {
            continue;
        }
        let ip = iface.ip();
        if ip.is_loopback() || !is_private_lan_ip(ip) {
            continue;
        }
        let prefix_len = match &iface.addr {
            IfAddr::V4(v4) => v4.prefixlen.min(32),
            IfAddr::V6(v6) => v6.prefixlen.min(128),
        };
        if prefix_len == 0 {
            continue;
        }
        let scope_id = match ip {
            IpAddr::V6(v6) if is_ipv6_link_local(v6) => {
                let Some(index) = iface.index.filter(|index| *index != 0) else {
                    continue;
                };
                index
            }
            _ => 0,
        };
        candidates.push(LocalLanInterface {
            ip,
            prefix_len,
            scope_id,
        });
    }
    candidates.sort_by_key(|iface| (lan_priority_tier(iface.ip), iface.ip, iface.scope_id));
    candidates.dedup_by_key(|iface| (iface.ip, iface.scope_id));
    candidates
}

fn lan_priority_tier(ip: IpAddr) -> u8 {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_link_local() {
                1
            } else {
                0
            }
        }
        IpAddr::V6(v6) => {
            if (v6.segments()[0] & 0xfe00) == 0xfc00 {
                2
            } else {
                3
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_predicates_accept_private_and_link_local_and_reject_public_and_special() {
        let private_ips: [&str; 9] = [
            "10.0.0.1",
            "10.255.255.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.0.1",
            "192.168.1.42",
            "169.254.1.2",
            "fd12:3456:789a::1",
            "fe80::1",
        ];
        for raw in private_ips {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_private_lan_ip(ip), "expected private LAN IP: {raw}");
            assert!(
                is_lan_or_loopback_ip(ip),
                "expected LAN or loopback IP: {raw}"
            );
        }

        for raw in ["127.0.0.1", "127.0.1.1", "::1"] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_private_lan_ip(ip), "loopback excluded: {raw}");
            assert!(is_lan_or_loopback_ip(ip), "loopback accepted: {raw}");
        }

        let rejected: [&str; 14] = [
            "0.0.0.0",
            "::",
            "255.255.255.255",
            "224.0.0.1",
            "239.255.73.71",
            "ff02::1",
            "100.64.0.1",
            "172.15.255.255",
            "172.32.0.1",
            "192.0.2.1",
            "198.18.0.1",
            "8.8.8.8",
            "1.1.1.1",
            "2001:db8::1",
        ];
        for raw in rejected {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_private_lan_ip(ip), "must reject {raw}");
            assert!(!is_lan_or_loopback_ip(ip), "must reject {raw}");
        }
    }

    #[test]
    fn filter_addrs_for_scope_enforces_loopback_and_local_interface_boundaries() {
        let input: Vec<SocketAddr> = vec![
            "127.0.0.1:41000".parse().unwrap(),
            "127.0.0.1:41000".parse().unwrap(),
            "[::1]:41001".parse().unwrap(),
            "192.168.1.50:41002".parse().unwrap(),
            "10.0.0.5:0".parse().unwrap(),
            "0.0.0.0:41003".parse().unwrap(),
            "239.255.73.71:41937".parse().unwrap(),
            "8.8.8.8:443".parse().unwrap(),
            "1.1.1.1:443".parse().unwrap(),
            "[fe80::1%7]:41004".parse().unwrap(),
        ];

        assert_eq!(
            filter_addrs_for_scope(&input, LanBindScope::LoopbackOnly),
            vec![
                "127.0.0.1:41000".parse().unwrap(),
                "[::1]:41001".parse().unwrap(),
            ]
        );
        let interfaces = [
            LocalLanInterface {
                ip: "192.168.1.2".parse().unwrap(),
                prefix_len: 24,
                scope_id: 0,
            },
            LocalLanInterface {
                ip: "fe80::2".parse().unwrap(),
                prefix_len: 64,
                scope_id: 7,
            },
        ];
        assert_eq!(
            filter_addrs_on_active_lan(&input, &interfaces),
            vec![
                "127.0.0.1:41000".parse().unwrap(),
                "[::1]:41001".parse().unwrap(),
                "192.168.1.50:41002".parse().unwrap(),
                "[fe80::1%7]:41004".parse().unwrap(),
            ]
        );
    }

    #[test]
    fn lan_dial_targets_must_match_an_active_on_link_subnet_and_ipv6_scope() {
        let interfaces = [
            LocalLanInterface {
                ip: "192.168.10.24".parse().unwrap(),
                prefix_len: 24,
                scope_id: 0,
            },
            LocalLanInterface {
                ip: "fd12:3456:789a::24".parse().unwrap(),
                prefix_len: 64,
                scope_id: 0,
            },
            LocalLanInterface {
                ip: "fe80::24".parse().unwrap(),
                prefix_len: 64,
                scope_id: 7,
            },
            LocalLanInterface {
                ip: "10.0.0.1".parse().unwrap(),
                prefix_len: 0,
                scope_id: 0,
            },
        ];

        for target in [
            "192.168.10.99:41000",
            "[fd12:3456:789a::99]:41001",
            "[fe80::99%7]:41002",
            "127.0.0.1:41003",
            "[::1]:41004",
        ] {
            let addr: SocketAddr = target.parse().unwrap();
            assert!(
                is_addr_on_active_lan(addr, &interfaces),
                "expected allow: {target}"
            );
        }

        for target in [
            "192.168.11.99:41000",
            "10.1.2.3:41001",
            "[fd12:3456:789b::99]:41002",
            "[fe80::99]:41003",
            "[fe80::99%8]:41004",
            "10.0.0.2:41005",
            "8.8.8.8:443",
        ] {
            let addr: SocketAddr = target.parse().unwrap();
            assert!(
                !is_addr_on_active_lan(addr, &interfaces),
                "expected deny: {target}"
            );
        }
    }
}
