use sysinfo::{Cpu, MINIMUM_CPU_UPDATE_INTERVAL, System};

use crate::HostError;
use crate::family::{HostDetails, HostStats};

const DISK: &str = "/";

pub(crate) struct Machine {
    system: System,
    sampled: bool,
}

struct Disk {
    used: u64,
    total: u64,
}

impl Machine {
    pub(crate) fn open() -> Result<Self, HostError> {
        Ok(Self {
            system: System::new()?,
            sampled: false,
        })
    }

    pub(crate) fn stats(&mut self) -> Result<HostStats, HostError> {
        self.sample_cpu();
        self.system.refresh_memory();
        let disk = disk()?;
        let cpu_usage: f32 = self.system.cpus().iter().map(Cpu::usage).sum();
        Ok(HostStats {
            cpu_percent: cpu_usage.round() as u32,
            cores: self.cores(),
            ram_percent: percent(self.system.used_memory(), self.system.total_memory())
                .ok_or(HostError::Unreadable("memory"))?,
            disk_percent: percent(disk.used, disk.total).ok_or(HostError::Unreadable(DISK))?,
        })
    }

    pub(crate) fn details(&mut self) -> Result<HostDetails, HostError> {
        self.sample_cpu();
        self.system.refresh_memory();
        let disk = disk()?;
        let load = System::load_average()?;
        Ok(HostDetails {
            hostname: System::host_name()?,
            os: System::long_os_version()?,
            uptime_secs: System::uptime()?,
            cores: self.cores(),
            load: [load.one, load.five, load.fifteen],
            ram_used: self.system.used_memory(),
            ram_total: self.system.total_memory(),
            disk_used: disk.used,
            disk_total: disk.total,
        })
    }

    fn sample_cpu(&mut self) {
        self.system.refresh_cpu_usage();
        if !self.sampled {
            std::thread::sleep(MINIMUM_CPU_UPDATE_INTERVAL);
            self.system.refresh_cpu_usage();
            self.sampled = true;
        }
    }

    fn cores(&self) -> u32 {
        u32::try_from(self.system.cpus().len()).unwrap_or(u32::MAX)
    }
}

fn disk() -> Result<Disk, HostError> {
    let disk = rustix::fs::statvfs(DISK).map_err(std::io::Error::from)?;
    let used = disk.f_blocks.saturating_sub(disk.f_bfree);
    Ok(Disk {
        used: used * disk.f_frsize,
        total: (used + disk.f_bavail) * disk.f_frsize,
    })
}

fn percent(part: u64, whole: u64) -> Option<u8> {
    if whole == 0 {
        return None;
    }
    u8::try_from((part * 100).div_ceil(whole)).ok()
}
