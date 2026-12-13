//! Live performance numbers for a running server: CPU and memory of its process tree
//! (on Android the Java server runs under PRoot, so children are included) and TPS.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use super::config::ServerCoreType;
use super::process::ServerProcessManager;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerStats {
    /// Share of the whole machine's CPU, 0-100
    #[specta(type = i32)]
    pub cpu_percent: f32,
    pub memory_mb: u32,
    pub system_memory_used_mb: u32,
    pub system_memory_total_mb: u32,
    /// Ticks per second over the last minute (Paper/Purpur/Folia only)
    #[specta(type = Option<i32>)]
    pub tps: Option<f32>,
}

/// Returns whether TPS sampling applies to the given server core.
pub fn core_supports_tps(core: &ServerCoreType) -> bool {
    matches!(
        core,
        ServerCoreType::Paper | ServerCoreType::Purpur | ServerCoreType::Folia
    )
}

/// Live process-tree metrics sample with fractional precision and no whole-device memory fields.
#[derive(Debug, Clone, PartialEq)]
pub struct RemoteProcessSample {
    pub sample_time_unix_ms: u64,
    pub cpu_percent: f64,
    pub memory_mb: f64,
    pub tps: Option<f64>,
}

/// Errors returned when sampling live server metrics without falling back to zeroed values.
#[derive(Debug, thiserror::Error)]
pub enum StatsReadError {
    #[error("metrics sampler state lock is poisoned")]
    LockPoisoned,
    #[error("server process {0} was not found")]
    ProcessNotFound(u32),
    #[error("metrics sampling worker failed: {0}")]
    TaskJoin(#[from] tokio::task::JoinError),
}

/// Kept between calls: CPU usage is measured as the difference since the last refresh
static SYSTEM: Mutex<Option<System>> = Mutex::new(None);

fn try_process_tree_usage(root: u32) -> Result<(f32, u64, u64, u64), StatsReadError> {
    let mut guard = SYSTEM.lock().map_err(|_| StatsReadError::LockPoisoned)?;
    let sys = guard.get_or_insert_with(System::new);
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cpu().with_memory(),
    );
    sys.refresh_memory();

    let root_pid = Pid::from_u32(root);
    let in_tree = |mut pid: Pid| -> bool {
        // Walk up the parent chain (bounded, in case of cycles in stale data)
        for _ in 0..16 {
            if pid == root_pid {
                return true;
            }
            match sys.process(pid).and_then(|p| p.parent()) {
                Some(parent) => pid = parent,
                None => return false,
            }
        }
        false
    };
    let mut mem = 0u64;
    // (pid, sysinfo's CPU %) of every process in the tree
    let mut tree: Vec<(u32, f32)> = Vec::new();
    for (pid, process) in sys.processes() {
        // On Linux/Android every thread is listed as a task sharing its process's memory;
        // counting them would multiply the JVM's RAM by its thread count
        if process.thread_kind().is_some() {
            continue;
        }
        if in_tree(*pid) {
            mem += process.memory();
            tree.push((pid.as_u32(), process.cpu_usage()));
        }
    }
    if tree.is_empty() {
        return Err(StatsReadError::ProcessNotFound(root));
    }
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1) as f32;
    // sysinfo's per-process CPU needs /proc/stat, which Android doesn't let apps read
    // (it silently reports 0); measure from the processes' own counters instead
    #[cfg(target_os = "android")]
    let cpu = proc_cpu_percent(root_pid.as_u32(), tree.iter().map(|(pid, _)| *pid));
    #[cfg(not(target_os = "android"))]
    let cpu: f32 = tree.iter().map(|(_, cpu)| cpu).sum();
    Ok((
        (cpu / cores).clamp(0.0, 100.0),
        mem,
        sys.used_memory(),
        sys.total_memory(),
    ))
}

/// CPU (% of all cores) and resident memory of `root` and all its descendants
fn process_tree_usage(root: u32) -> (f32, u64, u64, u64) {
    try_process_tree_usage(root).unwrap_or((0.0, 0, 0, 0))
}

/// Previous CPU-time reading per root process: (when, total clock ticks)
#[cfg(target_os = "android")]
static CPU_SAMPLES: LazyLock<Mutex<HashMap<u32, (std::time::Instant, u64)>>> =
    LazyLock::new(Default::default);

/// CPU time (user + system clock ticks) of a process and all its threads
#[cfg(target_os = "android")]
fn proc_cpu_ticks(pid: u32) -> Option<u64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    parse_cpu_ticks(&stat)
}

/// utime + stime from /proc/<pid>/stat (fields 14 and 15). The name in parentheses can
/// contain spaces, so count fields from after its closing parenthesis.
#[cfg(any(target_os = "android", test))]
fn parse_cpu_ticks(stat: &str) -> Option<u64> {
    let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    Some(fields.get(11)?.parse::<u64>().ok()? + fields.get(12)?.parse::<u64>().ok()?)
}

/// CPU use of the process tree since the last call, as % of one core
#[cfg(target_os = "android")]
fn proc_cpu_percent(root: u32, tree: impl Iterator<Item = u32>) -> f32 {
    let ticks: u64 = tree.filter_map(proc_cpu_ticks).sum();
    let now = std::time::Instant::now();
    let Ok(mut samples) = CPU_SAMPLES.lock() else {
        return 0.0;
    };
    let previous = samples.insert(root, (now, ticks));
    let Some((then, before)) = previous else {
        return 0.0;
    };
    let elapsed = now.duration_since(then).as_secs_f32();
    // SAFETY: sysconf only reads a system constant
    let per_second = match unsafe { libc::sysconf(libc::_SC_CLK_TCK) } {
        n if n > 0 => n as f32,
        _ => 100.0,
    };
    if elapsed <= 0.0 {
        return 0.0;
    }
    // A child process that exited takes its ticks with it; that's a drop, not negative use
    ticks.saturating_sub(before) as f32 / per_second / elapsed * 100.0
}

/// "TPS from last 1m, 5m, 15m: 20.0, 19.98, *20.0" -> 20.0
fn parse_tps(line: &str) -> Option<f32> {
    let values = line.rsplit_once(": ")?.1;
    values
        .split(',')
        .next()?
        .trim()
        .trim_start_matches('*')
        .parse()
        .ok()
}

async fn query_tps(pm: &ServerProcessManager, server_id: &str, has_tps: bool) -> Option<f32> {
    if !has_tps {
        return None;
    }
    pm.query_typed(
        server_id,
        "tps",
        |l| l.contains("TPS from last"),
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|l| parse_tps(&l))
}

/// Samples process CPU percentage, fractional memory in MiB, and optional TPS for remote viewers.
///
/// Fails explicitly instead of returning synthetic zeroed metrics if the process cannot be read.
pub async fn sample_remote_metrics(
    pm: &ServerProcessManager,
    server_id: &str,
    pid: u32,
    has_tps: bool,
) -> Result<RemoteProcessSample, StatsReadError> {
    let (cpu, mem_bytes, _, _) =
        tokio::task::spawn_blocking(move || try_process_tree_usage(pid)).await??;
    let tps = query_tps(pm, server_id, has_tps).await.map(f64::from);
    let sample_time_unix_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| {
            u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
        });
    Ok(RemoteProcessSample {
        sample_time_unix_ms,
        cpu_percent: f64::from(cpu),
        memory_mb: (mem_bytes as f64) / (1024.0 * 1024.0),
        tps,
    })
}

pub async fn stats(
    pm: &ServerProcessManager,
    server_id: &str,
    pid: u32,
    has_tps: bool,
) -> ServerStats {
    let (cpu, mem, used, total) = tokio::task::spawn_blocking(move || process_tree_usage(pid))
        .await
        .unwrap_or((0.0, 0, 0, 0));
    let tps = query_tps(pm, server_id, has_tps).await;
    let mb = |b: u64| (b / (1024 * 1024)).min(u32::MAX as u64) as u32;
    ServerStats {
        cpu_percent: cpu,
        memory_mb: mb(mem),
        system_memory_used_mb: mb(used),
        system_memory_total_mb: mb(total),
        tps,
    }
}

/// Samples kept per server: two minutes at one sample every SAMPLE_INTERVAL
pub const HISTORY_LEN: usize = 60;
const SAMPLE_INTERVAL: Duration = Duration::from_secs(2);

/// Recent samples from each server's latest run, retained after it exits.
static HISTORIES: LazyLock<Mutex<HashMap<String, VecDeque<ServerStats>>>> =
    LazyLock::new(Default::default);
/// Servers with a sampler task running
static SAMPLING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

async fn running_pid(pm: &ServerProcessManager, server_id: &str) -> Option<u32> {
    pm.get_running_servers()
        .await
        .into_iter()
        .find(|s| s.server_id == server_id && s.pid > 0)
        .map(|s| s.pid)
}

/// Starts recording stats for a server unless already recording.
/// The first sample from a new process replaces the previous run's history.
pub fn ensure_sampler(pm: ServerProcessManager, server_id: &str, has_tps: bool) {
    {
        let Ok(mut sampling) = SAMPLING.lock() else {
            return;
        };
        if !sampling.insert(server_id.to_string()) {
            return;
        }
    }
    let server_id = server_id.to_string();
    tokio::spawn(async move {
        // The process can take a moment to appear after a start request
        let mut missing = 0;
        let mut last_pid = None;
        loop {
            match running_pid(&pm, &server_id).await {
                Some(pid) => {
                    missing = 0;
                    let sample = stats(&pm, &server_id, pid, has_tps).await;
                    let active = pm.servers.lock().await;
                    if active
                        .get(&server_id)
                        .is_none_or(|server| server.pid != pid)
                    {
                        continue;
                    }
                    if let Ok(mut h) = HISTORIES.lock() {
                        let history = h.entry(server_id.clone()).or_default();
                        if last_pid != Some(pid) {
                            history.clear();
                        }
                        if history.len() >= HISTORY_LEN {
                            history.pop_front();
                        }
                        history.push_back(sample);
                    }
                    last_pid = Some(pid);
                }
                None => {
                    missing += 1;
                    if missing > 15 {
                        break;
                    }
                }
            }
            tokio::time::sleep(SAMPLE_INTERVAL).await;
        }
        if let Ok(mut sampling) = SAMPLING.lock() {
            sampling.remove(&server_id);
        }
    });
}

pub fn forget_history(server_id: &str) {
    if let Ok(mut histories) = HISTORIES.lock() {
        histories.remove(server_id);
    }
}

/// Recorded samples, oldest first
pub fn history(server_id: &str) -> Vec<ServerStats> {
    HISTORIES
        .lock()
        .ok()
        .and_then(|h| h.get(server_id).map(|q| q.iter().cloned().collect()))
        .unwrap_or_default()
}

/// Interfaces that aren't the real local network (VPNs, virtual switches, containers)
const VIRTUAL_INTERFACES: [&str; 14] = [
    "warp",
    "vpn",
    "tun",
    "tap",
    "wg",
    "wireguard",
    "zerotier",
    "tailscale",
    "vethernet",
    "docker",
    "virtualbox",
    "vmware",
    "hyper-v",
    "utun",
];

/// How likely an interface is the Wi-Fi/Ethernet network friends are on
fn lan_score(name: &str, ip: std::net::Ipv4Addr) -> Option<u32> {
    let name = name.to_ascii_lowercase();
    if ip.is_loopback() || ip.is_link_local() || !ip.is_private() {
        return None;
    }
    if VIRTUAL_INTERFACES.iter().any(|v| name.contains(v)) {
        return None;
    }
    // Linux/Android/macOS names (wlan0, eth0, en0) by prefix; Windows names by word
    let physical = ["wlan", "eth", "en"].iter().any(|p| name.starts_with(p))
        || ["wi-fi", "wifi", "wireless", "ethernet"]
            .iter()
            .any(|p| name.contains(p));
    let home_range = ip.octets()[0] == 192;
    Some(u32::from(physical) * 2 + u32::from(home_range))
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LanEndpoint {
    pub interface_name: String,
    pub host: String,
}

fn shareable_address(ip: std::net::IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    match ip {
        std::net::IpAddr::V4(ip) => !ip.is_link_local() && !ip.is_broadcast(),
        std::net::IpAddr::V6(ip) => !ip.is_unicast_link_local(),
    }
}

pub fn lan_endpoints() -> std::io::Result<Vec<LanEndpoint>> {
    let interfaces = if_addrs::get_if_addrs()?;
    let mut addresses = std::collections::BTreeSet::new();
    for interface in interfaces {
        let ip = interface.ip();
        if interface.is_oper_up() && shareable_address(ip) {
            addresses.insert((interface.name, ip));
        }
    }
    Ok(addresses
        .into_iter()
        .map(|(interface_name, ip)| LanEndpoint {
            interface_name,
            host: ip.to_string(),
        })
        .collect())
}

/// This device's address on the local network
pub fn lan_address() -> Option<String> {
    let best = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| match iface.ip() {
            std::net::IpAddr::V4(ip) => lan_score(&iface.name, ip).map(|score| (score, ip)),
            std::net::IpAddr::V6(_) => None,
        })
        .max_by_key(|(score, _)| *score);
    if let Some((_, ip)) = best {
        return Some(ip.to_string());
    }
    // Fallback: the interface of the default route (connecting a UDP socket sends nothing)
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then(|| ip.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_tps() {
        assert_eq!(
            super::parse_tps("[12:00:00 INFO]: TPS from last 1m, 5m, 15m: 19.5, 20.0, 20.0"),
            Some(19.5)
        );
        assert_eq!(
            super::parse_tps("TPS from last 1m, 5m, 15m: *20.0, *20.0, *20.0"),
            Some(20.0)
        );
    }

    #[test]
    fn parses_cpu_ticks() {
        // Process names can contain spaces and parentheses
        let stat = "1234 (java (main) x) S 1 1234 1234 0 -1 4194560 100 0 0 0 250 75 0 0 20 0 42";
        assert_eq!(super::parse_cpu_ticks(stat), Some(325));
        assert_eq!(super::parse_cpu_ticks("garbage"), None);
    }

    #[test]
    fn measures_own_process() {
        let (_, mem, _, total) = super::process_tree_usage(std::process::id());
        assert!(mem > 0 && total > 0);
    }
}

#[cfg(test)]
mod lan_tests {
    use std::net::Ipv4Addr;

    #[test]
    fn excludes_addresses_that_cannot_be_shared_as_plain_hosts() {
        for address in [
            "127.0.0.1",
            "0.0.0.0",
            "169.254.10.1",
            "::1",
            "fe80::1",
            "ff02::1",
        ] {
            assert!(!super::shareable_address(address.parse().unwrap()));
        }
        for address in ["192.168.1.4", "10.0.0.5", "fd12::5"] {
            assert!(super::shareable_address(address.parse().unwrap()));
        }
    }

    #[test]
    fn prefers_wifi_over_vpn() {
        assert_eq!(
            super::lan_score("CloudflareWARP", Ipv4Addr::new(172, 16, 0, 2)),
            None
        );
        assert_eq!(
            super::lan_score("vEthernet (WSL)", Ipv4Addr::new(172, 25, 208, 1)),
            None
        );
        assert_eq!(super::lan_score("Wi-Fi", Ipv4Addr::new(8, 8, 8, 8)), None);
        assert!(
            super::lan_score("wlan0", Ipv4Addr::new(192, 168, 8, 6))
                > super::lan_score("rmnet0", Ipv4Addr::new(10, 0, 0, 5))
        );
    }

    #[test]
    #[ignore]
    fn print_lan_address() {
        for iface in if_addrs::get_if_addrs().unwrap() {
            println!("{} {}", iface.name, iface.ip());
        }
        println!("=> {:?}", super::lan_address());
    }
}
