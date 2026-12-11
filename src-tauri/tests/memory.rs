//! Memory-regression tests for the Typst compiler paths: repeated edits, image renders, inline
//! maths/blocks, data-file reads, and completions must stay flat in RSS once warmed up (catching
//! missing `comemo::evict` or unbounded global caches).

use std::fs;
use std::sync::Mutex;
use tempfile::TempDir;
use typei_lib::{completions, data, maths, pages, pictures, problems};

/// Serializes RSS measurements within this test binary so concurrent tests don't skew deltas.
static RSS_LOCK: Mutex<()> = Mutex::new(());

#[cfg(target_os = "macos")]
fn resident_mb() -> Option<f64> {
    #[repr(C)]
    struct MachTaskBasicInfo {
        virtual_size: u64,
        resident_size: u64,
        resident_size_max: u64,
        user_time: [i32; 2],
        system_time: [i32; 2],
        policy: i32,
        suspend_count: i32,
    }
    unsafe extern "C" {
        fn mach_task_self() -> u32;
        fn task_info(target_task: u32, flavor: i32, out: *mut MachTaskBasicInfo, count: *mut u32) -> i32;
    }
    const MACH_TASK_BASIC_INFO: i32 = 20;
    let mut info = std::mem::MaybeUninit::<MachTaskBasicInfo>::zeroed();
    let mut count = (std::mem::size_of::<MachTaskBasicInfo>() / std::mem::size_of::<u32>()) as u32;
    // SAFETY: `info` is properly sized for `MACH_TASK_BASIC_INFO` and initialized only on success.
    let kr = unsafe { task_info(mach_task_self(), MACH_TASK_BASIC_INFO, info.as_mut_ptr(), &mut count) };
    if kr == 0 {
        let info = unsafe { info.assume_init() };
        Some(info.resident_size as f64 / (1024.0 * 1024.0))
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn resident_mb() -> Option<f64> {
    let statm = fs::read_to_string("/proc/self/statm").ok()?;
    let pages: u64 = statm.split_whitespace().nth(1)?.parse().ok()?;
    Some((pages * 4096) as f64 / (1024.0 * 1024.0))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn resident_mb() -> Option<f64> {
    None
}

fn assert_bounded_growth(label: &str, warmup: f64, after: f64, max_growth_mb: f64) {
    let growth = after - warmup;
    assert!(
        growth <= max_growth_mb,
        "{label}: RSS grew by {growth:.1} MB after warmup ({warmup:.1} MB -> {after:.1} MB, limit {max_growth_mb:.1} MB)"
    );
}

#[test]
fn repeated_page_renders_and_problem_checks_stay_bounded() {
    let _guard = RSS_LOCK.lock().unwrap();
    let ws = TempDir::new().unwrap();
    let section = "= Section\n\nLorem ipsum dolor sit amet, consectetur adipiscing elit. We compute $sum_(i=1)^n x_i^2 / sqrt(n + 1)$.\n\n#table(columns: 4, [A], [B], [C], [D], [1], [2], [3], [4])\n\n";
    let base = section.repeat(20);

    let mut rss_at_warmup = None;
    for i in 0..100 {
        let note = format!("{base}\nEdit {i}: $alpha_{i} + beta_{i}$.");
        let drawn = pages::render_pages_at(&note, ws.path(), "note.typ").unwrap();
        let _ = problems::check_note_at(&note, ws.path(), "note.typ");
        drop(drawn);
        if i == 25 {
            rss_at_warmup = resident_mb();
        }
    }
    if let (Some(before), Some(after)) = (rss_at_warmup, resident_mb()) {
        // Without `comemo::evict`, 75 edits leak ~100+ MB; with eviction it stays within a few MB.
        assert_bounded_growth("pages + problems", before, after, 30.0);
    }
}

#[test]
fn repeated_renders_with_images_stay_bounded() {
    let _guard = RSS_LOCK.lock().unwrap();
    let ws = TempDir::new().unwrap();
    let (width, height) = (1200u32, 900u32);
    let mut rgba = vec![0u8; (width * height * 4) as usize];
    for i in 0..(width * height) as usize {
        rgba[i * 4] = (i % 251) as u8;
        rgba[i * 4 + 1] = ((i / 7) % 251) as u8;
        rgba[i * 4 + 2] = ((i / 13) % 251) as u8;
        rgba[i * 4 + 3] = 255;
    }
    let png = pictures::png(width, height, &rgba).unwrap();
    fs::write(ws.path().join("fig.png"), &png).unwrap();

    let base = "#image(\"fig.png\", width: 80%)\n\n".to_string() + &"Some body text with $x^2$.\n\n".repeat(40);
    let mut rss_at_warmup = None;
    for i in 0..50 {
        let note = format!("{base}\nRevision {i}.");
        let drawn = pages::render_pages_at(&note, ws.path(), "img.typ").unwrap();
        assert!(drawn.picture(0, 2.0).is_some());
        let _ = problems::check_note_at(&note, ws.path(), "img.typ");
        drop(drawn);
        if i == 15 {
            rss_at_warmup = resident_mb();
        }
    }
    if let (Some(before), Some(after)) = (rss_at_warmup, resident_mb()) {
        // Without `comemo::evict`, 35 image edits leak ~100+ MB; with eviction it stays flat.
        assert_bounded_growth("pages with images", before, after, 35.0);
    }
}

#[test]
fn repeated_maths_and_block_renders_stay_bounded() {
    let _guard = RSS_LOCK.lock().unwrap();
    let mut rss_at_warmup = None;
    for i in 0..120 {
        let eq = format!("$sum_(k=1)^{{{i}}} x_k^2 / (k + {i})$");
        assert!(maths::render_maths(&eq).unwrap().contains("<svg"));
        if i % 2 == 0 {
            let block = format!("#table(columns: 3, [A{i}], [B{i}], [C{i}], [1], [2], [{i}])");
            assert!(maths::render_block(&block).unwrap().contains("<svg"));
        }
        if i == 30 {
            rss_at_warmup = resident_mb();
        }
    }
    if let (Some(before), Some(after)) = (rss_at_warmup, resident_mb()) {
        assert_bounded_growth("maths + blocks", before, after, 30.0);
    }
}

#[test]
fn repeated_data_reads_and_completions_stay_bounded() {
    let _guard = RSS_LOCK.lock().unwrap();
    let ws = TempDir::new().unwrap();
    let mut csv = String::from("id,name,score\n");
    for row in 0..500 {
        csv.push_str(&format!("{row},item_{row},{:.2}\n", row as f64 * 1.5));
    }
    fs::write(ws.path().join("results.csv"), &csv).unwrap();

    let mut rss_at_warmup = None;
    for i in 0..50 {
        let _ = data::read_table(ws.path(), "results.csv").unwrap();
        let _ = data::read_data(ws.path(), "results.csv").unwrap();
        let note = format!("#let v{i} = 1\n#set text(");
        let _ = completions::complete_at(&note, note.len(), true, ws.path(), "note.typ");
        if i == 15 {
            rss_at_warmup = resident_mb();
        }
    }
    if let (Some(before), Some(after)) = (rss_at_warmup, resident_mb()) {
        assert_bounded_growth("data + completions", before, after, 30.0);
    }
}
