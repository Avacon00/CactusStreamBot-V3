//! Systemauslastung für das Dashboard-Widget (Redesign v3): CPU und RAM des Rechners,
//! GPU-Last mit VRAM und der Datenträger, auf dem OBS aufnimmt.
//!
//! Nur gemessene Werte: Was die Plattform nicht liefert, bleibt `None` und die
//! Oberfläche zeigt „keine Daten“.
//! - CPU/RAM/Datenträger: `sysinfo` (Linux, Windows, macOS).
//! - GPU: AMD unter Linux über sysfs (`gpu_busy_percent`, `mem_info_vram_*`),
//!   sonst NVIDIA über `nvidia-smi`, falls installiert. Andere GPUs: `None`.

use serde::Serialize;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use sysinfo::{CpuRefreshKind, DiskKind, Disks, System};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GpuStats {
    pub name: Option<String>,
    pub percent: f64,
    pub vram_used_bytes: Option<u64>,
    pub vram_total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiskStats {
    pub mount_point: String,
    pub kind: Option<String>,
    pub total_bytes: u64,
    pub free_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub cpu_name: Option<String>,
    pub cpu_percent: f64,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    pub gpu: Option<GpuStats>,
    pub disk: Option<DiskStats>,
}

/// Bereinigt rohe CPU-Brand-Strings (z. B. „AMD Ryzen 7 9800X3D 8-Core Processor“ →
/// „AMD Ryzen 7 9800X3D“, „13th Gen Intel(R) Core(TM) i7-13700K CPU @ 3.40GHz“ →
/// „Intel Core i7-13700K“).
pub fn clean_cpu_name(raw: &str) -> Option<String> {
    let mut s = raw
        .replace("(R)", "")
        .replace("(r)", "")
        .replace("(TM)", "")
        .replace("(tm)", "");
    if let Some((before_at, _)) = s.split_once(" @ ") {
        s = before_at.to_string();
    }
    if let Some((before_with, _)) = s.split_once(" with ") {
        s = before_with.to_string();
    }
    if let Some((before_w, _)) = s.split_once(" w/ ") {
        s = before_w.to_string();
    }
    // Führendes „13th Gen “ o. Ä. vor „Intel“ entfernen, damit „Intel Core …“ vorn steht.
    if let Some(idx) = s.find("Intel") {
        if idx > 0 && s[..idx].contains("Gen") {
            s = s[idx..].to_string();
        }
    }
    let mut tokens: Vec<&str> = s.split_whitespace().collect();
    if tokens
        .last()
        .is_some_and(|t| t.eq_ignore_ascii_case("processor") || t.eq_ignore_ascii_case("cpu"))
    {
        tokens.pop();
    }
    if tokens.last().is_some_and(|t| {
        let lower = t.to_ascii_lowercase();
        lower.ends_with("-core")
            && lower
                .trim_end_matches("-core")
                .chars()
                .all(|c| c.is_ascii_digit())
    }) {
        tokens.pop();
    }
    if tokens.last().is_some_and(|t| t.eq_ignore_ascii_case("cpu")) {
        tokens.pop();
    }
    let cleaned = tokens.join(" ");
    (!cleaned.is_empty()).then_some(cleaned)
}

fn system() -> &'static Mutex<System> {
    static SYSTEM: OnceLock<Mutex<System>> = OnceLock::new();
    SYSTEM.get_or_init(|| {
        let mut sys = System::new();
        // Erste Messung inkl. CPU-Brand als Basis: die CPU-Last ergibt sich aus der Differenz zum nächsten Aufruf.
        sys.refresh_cpu_specifics(CpuRefreshKind::everything());
        Mutex::new(sys)
    })
}

fn detected_cpu_name() -> Option<String> {
    static CPU_NAME: OnceLock<Option<String>> = OnceLock::new();
    CPU_NAME
        .get_or_init(|| {
            let from_sysinfo = {
                let sys = system()
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                sys.cpus().iter().find_map(|c| clean_cpu_name(c.brand()))
            };
            if from_sysinfo.is_some() {
                return from_sysinfo;
            }
            #[cfg(target_os = "linux")]
            {
                if let Ok(cpuinfo) = std::fs::read_to_string("/proc/cpuinfo") {
                    for line in cpuinfo.lines() {
                        if let Some((key, val)) = line.split_once(':') {
                            if key.trim().eq_ignore_ascii_case("model name") {
                                if let Some(cleaned) = clean_cpu_name(val) {
                                    return Some(cleaned);
                                }
                            }
                        }
                    }
                }
            }
            None
        })
        .clone()
}

/// Längster Einhängepunkt, der `path` enthält (der Datenträger der OBS-Aufnahmen).
pub fn pick_disk<'a>(
    mounts: &'a [(String, u64, u64, Option<String>)],
    path: &str,
) -> Option<&'a (String, u64, u64, Option<String>)> {
    let target = Path::new(path);
    mounts
        .iter()
        .filter(|(mount, total, _, _)| *total > 0 && target.starts_with(Path::new(mount)))
        .max_by_key(|(mount, _, _, _)| mount.len())
}

fn disk_for(path: &str) -> Option<DiskStats> {
    let disks = Disks::new_with_refreshed_list();
    let mounts: Vec<(String, u64, u64, Option<String>)> = disks
        .iter()
        .map(|d| {
            let kind = match d.kind() {
                DiskKind::SSD => Some("SSD".to_string()),
                DiskKind::HDD => Some("HDD".to_string()),
                DiskKind::Unknown(_) => None,
            };
            (
                d.mount_point().to_string_lossy().into_owned(),
                d.total_space(),
                d.available_space(),
                kind,
            )
        })
        .collect();
    pick_disk(&mounts, path).map(|(mount, total, free, kind)| DiskStats {
        mount_point: mount.clone(),
        kind: kind.clone(),
        total_bytes: *total,
        free_bytes: *free,
    })
}

/// Zeile von `nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total[,name] --format=csv,noheader,nounits`
/// (VRAM in MiB) lesen.
pub fn parse_nvidia_smi(line: &str) -> Option<GpuStats> {
    let raw_parts: Vec<&str> = line.split(',').map(str::trim).collect();
    if raw_parts.len() < 3 {
        return None;
    }
    let util = raw_parts[0].parse::<f64>().ok()?;
    let used = raw_parts[1].parse::<f64>().ok()?;
    let total = raw_parts[2].parse::<f64>().ok()?;
    let name = if raw_parts.len() >= 4 {
        let joined = raw_parts[3..].join(", ");
        let trimmed = joined.trim();
        (!trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("[N/A]")).then(|| trimmed.to_string())
    } else {
        None
    };
    const MIB: f64 = 1024.0 * 1024.0;
    Some(GpuStats {
        name,
        percent: util.clamp(0.0, 100.0),
        vram_used_bytes: Some((used * MIB) as u64),
        vram_total_bytes: Some((total * MIB) as u64),
    })
}

/// Sucht den AMD-Marketingnamen in `/usr/share/libdrm/amdgpu.ids`-Inhalt anhand von
/// Hex-Device-ID (z. B. `"7550"`) und optionaler Hex-Revision (z. B. `"C0"`).
/// Nur unter Linux und in Tests gebraucht; sonst wäre sie toter Code (Clippy `-D warnings`).
#[cfg(any(target_os = "linux", test))]
pub fn lookup_amdgpu_id(
    ids_content: &str,
    device_hex: &str,
    revision_hex: Option<&str>,
) -> Option<String> {
    let dev = device_hex
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    let rev = revision_hex.map(|r| r.trim().trim_start_matches("0x").trim_start_matches("0X"));
    let mut fallback: Option<String> = None;
    for line in ids_content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.splitn(3, ',');
        let Some(d) = parts.next().map(str::trim) else {
            continue;
        };
        let Some(r) = parts.next().map(str::trim) else {
            continue;
        };
        let Some(name) = parts.next().map(str::trim) else {
            continue;
        };
        if !d.eq_ignore_ascii_case(dev) || name.is_empty() {
            continue;
        }
        if rev.is_some_and(|target_rev| r.eq_ignore_ascii_case(target_rev)) {
            return Some(name.to_string());
        }
        if fallback.is_none() {
            fallback = Some(name.to_string());
        }
    }
    fallback
}

#[cfg(target_os = "linux")]
fn amd_gpu_name(device_dir: &Path) -> Option<String> {
    if let Ok(product) = std::fs::read_to_string(device_dir.join("product_name")) {
        let trimmed = product.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let dev_hex = std::fs::read_to_string(device_dir.join("device")).ok()?;
    let rev_hex = std::fs::read_to_string(device_dir.join("revision")).ok();
    if let Ok(ids) = std::fs::read_to_string("/usr/share/libdrm/amdgpu.ids") {
        if let Some(found) = lookup_amdgpu_id(&ids, &dev_hex, rev_hex.as_deref()) {
            return Some(found);
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn amd_sysfs_gpu() -> Option<GpuStats> {
    let read_u64 = |p: &Path| std::fs::read_to_string(p).ok()?.trim().parse::<u64>().ok();
    let entries = std::fs::read_dir("/sys/class/drm").ok()?;
    let mut best: Option<(std::path::PathBuf, GpuStats)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // Nur die Karten selbst (card0), nicht ihre Anschlüsse (card0-DP-1).
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let device = entry.path().join("device");
        let Some(busy) = read_u64(&device.join("gpu_busy_percent")) else {
            continue;
        };
        let candidate = GpuStats {
            name: None,
            percent: (busy as f64).clamp(0.0, 100.0),
            vram_used_bytes: read_u64(&device.join("mem_info_vram_used")),
            vram_total_bytes: read_u64(&device.join("mem_info_vram_total")),
        };
        // Bei mehreren Karten zählt die mit dem größten VRAM (in der Regel die dedizierte).
        let bigger = match &best {
            None => true,
            Some((_, b)) => {
                candidate.vram_total_bytes.unwrap_or(0) > b.vram_total_bytes.unwrap_or(0)
            }
        };
        if bigger {
            best = Some((device, candidate));
        }
    }
    best.map(|(device_dir, mut stats)| {
        stats.name = amd_gpu_name(&device_dir);
        stats
    })
}

#[cfg(not(target_os = "linux"))]
fn amd_sysfs_gpu() -> Option<GpuStats> {
    None
}

fn nvidia_gpu() -> Option<GpuStats> {
    let mut cmd = std::process::Command::new("nvidia-smi");
    cmd.args([
        "--query-gpu=utilization.gpu,memory.used,memory.total,name",
        "--format=csv,noheader,nounits",
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: kein Konsolenfenster
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find_map(parse_nvidia_smi)
}

fn gpu() -> Option<GpuStats> {
    amd_sysfs_gpu().or_else(nvidia_gpu)
}

fn collect(disk_path: Option<String>) -> SystemStats {
    let (cpu_percent, memory_used_bytes, memory_total_bytes) = {
        let mut sys = system()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let total = sys.total_memory();
        (
            f64::from(sys.global_cpu_usage()).clamp(0.0, 100.0),
            total.saturating_sub(sys.available_memory()),
            total,
        )
    };
    SystemStats {
        cpu_name: detected_cpu_name(),
        cpu_percent,
        memory_used_bytes,
        memory_total_bytes,
        gpu: gpu(),
        disk: disk_path
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .and_then(disk_for),
    }
}

/// `disk_path`: Aufnahmeordner von OBS (`GetRecordDirectory`); ohne Pfad kein Datenträger.
#[tauri::command]
pub async fn system_stats(disk_path: Option<String>) -> Result<SystemStats, String> {
    tauri::async_runtime::spawn_blocking(move || collect(disk_path))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nvidia_smi_line_is_parsed_in_bytes() {
        let gpu = parse_nvidia_smi("41, 3277, 8192").expect("valid line");
        assert_eq!(gpu.name, None);
        assert_eq!(gpu.percent, 41.0);
        assert_eq!(gpu.vram_used_bytes, Some(3277 * 1024 * 1024));
        assert_eq!(gpu.vram_total_bytes, Some(8192 * 1024 * 1024));

        let with_name = parse_nvidia_smi("41, 3277, 8192, NVIDIA GeForce RTX 4070")
            .expect("valid line with name");
        assert_eq!(with_name.name.as_deref(), Some("NVIDIA GeForce RTX 4070"));
        assert!(parse_nvidia_smi("[N/A], 1, 2").is_none());
        assert!(parse_nvidia_smi("5, 1").is_none());
    }

    #[test]
    fn clean_cpu_name_strips_noise_and_keeps_vendor_model() {
        assert_eq!(
            clean_cpu_name("AMD Ryzen 7 9800X3D 8-Core Processor").as_deref(),
            Some("AMD Ryzen 7 9800X3D")
        );
        assert_eq!(
            clean_cpu_name("13th Gen Intel(R) Core(TM) i7-13700K CPU @ 3.40GHz").as_deref(),
            Some("Intel Core i7-13700K")
        );
    }

    #[test]
    fn amdgpu_ids_lookup_matches_device_and_revision() {
        let sample =
            "# comment\n7550,\tC0,\tAMD Radeon RX 9070 XT\n7550,\tC3,\tAMD Radeon RX 9070\n";
        assert_eq!(
            lookup_amdgpu_id(sample, "0x7550\n", Some("0xc0\n")).as_deref(),
            Some("AMD Radeon RX 9070 XT")
        );
        assert_eq!(
            lookup_amdgpu_id(sample, "0x7550", Some("0xc3")).as_deref(),
            Some("AMD Radeon RX 9070")
        );
    }

    #[test]
    fn disk_is_the_longest_mount_containing_the_path() {
        let mounts = vec![
            ("/".to_string(), 100, 50, Some("SSD".to_string())),
            (
                "/media/games".to_string(),
                1000,
                400,
                Some("HDD".to_string()),
            ),
            ("/media/empty".to_string(), 0, 0, None),
        ];
        assert_eq!(
            pick_disk(&mounts, "/media/games/obs").map(|d| d.0.as_str()),
            Some("/media/games")
        );
        assert_eq!(
            pick_disk(&mounts, "/home/user/Videos").map(|d| d.0.as_str()),
            Some("/")
        );
        assert_eq!(
            pick_disk(&mounts, "/media/empty/x").map(|d| d.0.as_str()),
            Some("/")
        );
    }

    #[test]
    fn collect_reports_memory_and_a_bounded_cpu_value() {
        let stats = collect(None);
        assert!(stats.memory_total_bytes > 0);
        assert!(stats.memory_used_bytes <= stats.memory_total_bytes);
        assert!((0.0..=100.0).contains(&stats.cpu_percent));
        assert!(stats.disk.is_none());
    }
}
