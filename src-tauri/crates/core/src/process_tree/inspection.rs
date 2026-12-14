use super::{Effects, ProcessIdentity, TerminationError};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

pub(super) struct Native;

pub(super) fn capture(pid: u32) -> Option<ProcessIdentity> {
    if pid == 0 {
        return None;
    }
    #[cfg(target_os = "android")]
    {
        return capture_android(pid);
    }
    #[cfg(not(target_os = "android"))]
    {
        let mut system = System::new();
        let native_pid = Pid::from_u32(pid);
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[native_pid]),
            true,
            ProcessRefreshKind::nothing().without_tasks(),
        );
        system.process(native_pid).and_then(|process| {
            if process.thread_kind().is_some() {
                return None;
            }
            let start = process.start_time();
            if start == 0 {
                return None;
            }
            Some(ProcessIdentity::new(pid, start))
        })
    }
}

/// Android SELinux blocks `untrusted_app` from reading `/proc/stat`, which `sysinfo` needs
/// to compute `start_time()`. Same-UID `/proc/<pid>/stat` is readable and exposes the
/// process's monotonic `starttime` (field 22, in clock ticks since boot).
#[cfg(target_os = "android")]
fn capture_android(pid: u32) -> Option<ProcessIdentity> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let start_ticks = parse_proc_stat_start_time(&stat)?;
    Some(ProcessIdentity::new(pid, start_ticks))
}

#[cfg(any(target_os = "android", test))]
fn parse_proc_stat_start_time(stat: &str) -> Option<u64> {
    let (_, rest) = stat.rsplit_once(')')?;
    let mut fields = rest.split_whitespace();
    let state = fields.next()?;
    if matches!(state, "Z" | "X" | "x") {
        return None;
    }
    // Field 3 is `state` (consumed above); field 22 (`starttime`) is 19 fields later.
    let start_ticks = fields.nth(18)?.parse::<u64>().ok()?;
    if start_ticks == 0 {
        return None;
    }
    Some(start_ticks)
}

impl Effects for Native {
    async fn snapshot(
        &self,
        root: ProcessIdentity,
    ) -> Result<Vec<ProcessIdentity>, TerminationError> {
        tokio::task::spawn_blocking(move || snapshot(root))
            .await
            .map_err(TerminationError::Inspection)?
    }
    async fn alive(&self, identity: ProcessIdentity) -> Result<bool, TerminationError> {
        tokio::task::spawn_blocking(move || capture(identity.pid) == Some(identity))
            .await
            .map_err(TerminationError::Inspection)
    }
    async fn stop(
        &self,
        identity: ProcessIdentity,
        deadline: tokio::time::Instant,
    ) -> Result<(), TerminationError> {
        super::command::run(identity, deadline).await
    }
}

fn snapshot(root: ProcessIdentity) -> Result<Vec<ProcessIdentity>, TerminationError> {
    let mut system = System::new();
    // Linux tasks are threads, not child processes; signaling one can end the entire group.
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    let Some(process) = system.process(Pid::from_u32(root.pid)) else {
        return Ok(Vec::new());
    };
    if process.start_time() != root.proc_start {
        return Ok(Vec::new());
    }
    {
        let nodes = system
            .processes()
            .iter()
            .filter(|(_, process)| process.thread_kind().is_none())
            .map(|(pid, process)| Node {
                identity: ProcessIdentity::new(pid.as_u32(), process.start_time()),
                parent: process.parent().map(Pid::as_u32),
            })
            .collect::<Vec<_>>();
        descendant_order(root, &nodes)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Node {
    pub(super) identity: ProcessIdentity,
    pub(super) parent: Option<u32>,
}

pub(super) fn descendant_order(
    root: ProcessIdentity,
    nodes: &[Node],
) -> Result<Vec<ProcessIdentity>, TerminationError> {
    let mut targets = vec![root];
    let mut cursor = 0;
    while let Some(parent) = targets.get(cursor).copied() {
        for node in nodes {
            if node.parent != Some(parent.pid) {
                continue;
            }
            if node.identity.proc_start == 0 {
                return Err(TerminationError::IdentityUnavailable(node.identity.pid));
            }
            // A reused parent's older descendants cannot belong to this incarnation.
            if node.identity.proc_start < parent.proc_start {
                continue;
            }
            if targets.iter().any(|target| target.pid == node.identity.pid) {
                continue;
            }
            targets.push(node.identity);
        }
        cursor += 1;
    }
    targets.reverse();
    Ok(targets)
}

#[cfg(test)]
mod tests {
    use super::parse_proc_stat_start_time;

    #[test]
    fn parses_android_proc_stat_starttime() {
        let stat = "24530 (n.ingot:horizon) S 2330 2330 0 0 -1 4194624 29010 0 16 0 85 217 0 0 10 -10 18 0 37132599 15968186368";
        assert_eq!(parse_proc_stat_start_time(stat), Some(37132599));
    }

    #[test]
    fn parses_proc_stat_with_spaces_and_parentheses_in_comm() {
        let stat = "100 (my (weird) proc) R 1 1 0 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 987654 0";
        assert_eq!(parse_proc_stat_start_time(stat), Some(987654));
    }

    #[test]
    fn rejects_zombie_and_zero_starttime() {
        let zombie =
            "24530 (n.ingot:horizon) Z 2330 2330 0 0 -1 0 0 0 0 0 0 0 0 0 10 -10 1 0 37132599 0";
        assert_eq!(parse_proc_stat_start_time(zombie), None);

        let zero_start =
            "24530 (n.ingot:horizon) S 2330 2330 0 0 -1 0 0 0 0 0 0 0 0 0 10 -10 1 0 0 0";
        assert_eq!(parse_proc_stat_start_time(zero_start), None);
    }
}
