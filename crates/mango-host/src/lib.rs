pub mod family;

use std::io;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use mango_daemon::{EventSink, Service};

use crate::family::{Host, HostRequest, HostResponse, HostStats};

const FIRST_WINDOW: Duration = Duration::from_millis(200);
const DISK: &str = "/";

#[derive(Clone, Default)]
pub struct HostService {
    last: Arc<Mutex<Option<CpuTimes>>>,
}

impl Service for HostService {
    type Family = Host;

    async fn handle(&self, request: HostRequest, _events: EventSink<Host>) -> HostResponse {
        let HostRequest::Stats = request;
        let last = self.last.clone();
        match tokio::task::spawn_blocking(move || stats(&last)).await {
            Ok(Ok(stats)) => HostResponse::Stats(stats),
            Ok(Err(error)) => HostResponse::Error(error.to_string()),
            Err(error) => HostResponse::Error(error.to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CpuTimes {
    busy: u64,
    total: u64,
    cores: u32,
}

fn stats(last: &Mutex<Option<CpuTimes>>) -> io::Result<HostStats> {
    let now = read_cpu()?;
    let previous = last
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .replace(now);
    let (from, to) = match previous {
        Some(previous) if previous.total < now.total => (previous, now),
        _ => {
            std::thread::sleep(FIRST_WINDOW);
            let later = read_cpu()?;
            *last.lock().unwrap_or_else(PoisonError::into_inner) = Some(later);
            (now, later)
        }
    };
    let memory = std::fs::read_to_string("/proc/meminfo")?;
    Ok(HostStats {
        cpu_percent: cpu_percent(from, to),
        cores: to.cores,
        ram_percent: parse_ram_percent(&memory).ok_or_else(|| unreadable("/proc/meminfo"))?,
        disk_percent: disk_percent()?,
    })
}

fn unreadable(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("cannot read {what}"))
}

fn read_cpu() -> io::Result<CpuTimes> {
    parse_cpu(&std::fs::read_to_string("/proc/stat")?).ok_or_else(|| unreadable("/proc/stat"))
}

fn parse_cpu(stat: &str) -> Option<CpuTimes> {
    let mut lines = stat.lines();
    let mut fields = lines.next()?.strip_prefix("cpu ")?.split_whitespace();
    let mut times = [0u64; 8];
    for time in &mut times {
        *time = fields.next()?.parse().ok()?;
    }
    let total: u64 = times.iter().sum();
    let idle = times[3] + times[4];
    let cores = lines
        .take_while(|line| line.starts_with("cpu"))
        .count()
        .try_into()
        .ok()?;
    Some(CpuTimes {
        busy: total - idle,
        total,
        cores,
    })
}

fn cpu_percent(from: CpuTimes, to: CpuTimes) -> u32 {
    let total = to.total.saturating_sub(from.total);
    if total == 0 {
        return 0;
    }
    let busy = to.busy.saturating_sub(from.busy);
    u32::try_from(busy * 100 * u64::from(to.cores) / total).unwrap_or(u32::MAX)
}

fn parse_ram_percent(meminfo: &str) -> Option<u8> {
    let field = |name: &str| -> Option<u64> {
        meminfo
            .lines()
            .find_map(|line| line.strip_prefix(name))?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    };
    let total = field("MemTotal:")?;
    let available = field("MemAvailable:")?;
    percent(total.checked_sub(available)?, total)
}

fn disk_percent() -> io::Result<u8> {
    let disk = rustix::fs::statvfs(DISK)?;
    let used = disk.f_blocks.saturating_sub(disk.f_bfree);
    percent(used, used + disk.f_bavail).ok_or_else(|| unreadable(DISK))
}

fn percent(part: u64, whole: u64) -> Option<u8> {
    if whole == 0 {
        return None;
    }
    u8::try_from((part * 100).div_ceil(whole)).ok()
}

#[cfg(test)]
mod tests {
    use super::{CpuTimes, cpu_percent, parse_cpu, parse_ram_percent};

    const STAT: &str = "cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 50 0 25 400 25 0 0 0 0 0\ncpu1 50 0 25 400 25 0 0 0 0 0\nintr 1\n";

    #[test]
    fn cpu_use_is_summed_over_cores() {
        let from = parse_cpu(STAT).unwrap();
        assert_eq!(
            from,
            CpuTimes {
                busy: 150,
                total: 1000,
                cores: 2
            }
        );
        let to = CpuTimes {
            busy: 300,
            total: 1200,
            cores: 2,
        };
        assert_eq!(cpu_percent(from, to), 150);
    }

    #[test]
    fn ram_use_counts_what_is_not_available() {
        let meminfo = "MemTotal:       1000 kB\nMemFree:         100 kB\nMemAvailable:    510 kB\n";
        assert_eq!(parse_ram_percent(meminfo), Some(49));
        assert_eq!(parse_ram_percent("MemTotal: 1000 kB\n"), None);
    }
}
