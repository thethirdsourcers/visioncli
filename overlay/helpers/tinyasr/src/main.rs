//! tinyasr-server: VisionCLI's smallest and fastest local speech-to-text helper (tinyasr, on the CPU).
//! Speaks the same protocol as parakeet-server: one JSON request per stdin line.
//!   → {"id": 1, "wav": "/path/q.wav", "vocab": ["PaymentController", "Laravel"]}
//!   ← {"id": 1, "text": "…", "ms": 70}   or {"id": 1, "error": "…"}
//! Prints {"ready": true} when the models are loaded.
//! Usage: tinyasr-server <model folder> ; or `tinyasr-server <model folder> <file.wav> [term…]` for a one-off test.

use serde_json::{Value, json};
use std::io::BufRead;
use std::time::Instant;
use tinyasr::{DEFAULT_BEAM, Models, Transcription};

// shortcut: English only, like Parakeet v2; the bundled model also knows es, it and pt, when a language setting exists.
const LANG: &str = "en";
/// How hard the vocabulary pulls: from 3.5 up, ordinary words turn into terms ("Next, note which" → "Next.js").
const VOCAB_SCORE: f32 = 2.5;

/// The samples of a 16 kHz mono 16-bit WAV, which is what VisionCLI records.
fn samples(b: &[u8]) -> Result<Vec<f32>, String> {
    if b.len() < 12 || &b[..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return Err("not a WAV file".into());
    }
    let (mut i, mut supported) = (12, false);
    while i + 8 <= b.len() {
        let size = u32::from_le_bytes(b[i + 4..i + 8].try_into().unwrap()) as usize;
        let body = &b[i + 8..(i + 8).saturating_add(size).min(b.len())];
        match &b[i..i + 4] {
            // channels = 1, rate = 16000, bits = 16 (the format tag varies: PCM or extensible)
            b"fmt " => supported = body.len() >= 16 && body[2..4] == [1, 0] && body[4..8] == 16000u32.to_le_bytes() && body[14..16] == [16, 0],
            b"data" if supported => return Ok(body.chunks_exact(2).map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0).collect()),
            b"data" => break,
            _ => {}
        }
        i = (i + 8).saturating_add(size).saturating_add(size & 1);
    }
    Err("the WAV must be 16 kHz mono 16-bit".into())
}

fn transcribe(models: &Models, wav: &str, vocab: &[&str]) -> Result<String, String> {
    let audio = samples(&std::fs::read(wav).map_err(|e| e.to_string())?)?;
    let mut t = Transcription::new(models, LANG, DEFAULT_BEAM)?;
    t.set_context_phrases(vocab, VOCAB_SCORE);
    t.push(&audio);
    t.finish();
    let mut text = String::new();
    for w in t.flatten() {
        if !w.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&w.text);
    }
    Ok(text)
}

fn answer(models: &Models, id: &Value, wav: &str, vocab: &[&str]) {
    let started = Instant::now();
    match transcribe(models, wav, vocab) {
        Ok(text) => println!("{}", json!({"id": id, "text": text, "ms": started.elapsed().as_millis() as u64})),
        Err(e) => println!("{}", json!({"id": id, "error": e})),
    }
}

/// Performance cores: mixing in the slow ones makes every step wait for them.
#[cfg(target_os = "macos")]
fn threads() -> usize {
    let out = std::process::Command::new("/usr/sbin/sysctl").args(["-n", "hw.perflevel0.physicalcpu"]).output();
    out.ok().and_then(|o| String::from_utf8(o.stdout).ok()?.trim().parse().ok()).unwrap_or(4)
}

/// About the physical cores of a PC (two threads each), at most 4: more hardly helps and leaves less for other apps.
#[cfg(not(target_os = "macos"))]
fn threads() -> usize {
    std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).clamp(1, 4))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(dir) = args.first() else {
        eprintln!("usage: tinyasr-server <model folder> [file.wav [term…]]");
        std::process::exit(2);
    };
    let mut models = match Models::load_file(format!("{dir}/en-es-it-pt.tzf"), format!("{dir}/silero_vad.onnx")) {
        Ok(m) => m,
        Err(e) => {
            println!("{}", json!({"error": format!("load failed: {e}")}));
            std::process::exit(1);
        }
    };
    models.set_threads(threads());

    if let Some(wav) = args.get(1) {
        answer(&models, &json!(0), wav, &args[2..].iter().map(String::as_str).collect::<Vec<_>>());
        return;
    }
    println!("{}", json!({"ready": true}));
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(req) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(wav) = req["wav"].as_str() else { continue };
        let vocab: Vec<&str> = req["vocab"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        answer(&models, &req["id"], wav, &vocab);
    }
}

#[cfg(test)]
mod tests {
    use super::samples;

    fn wav(channels: u16, rate: u32, bits: u16, extra: &[u8]) -> Vec<u8> {
        let mut b = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0".to_vec();
        b.extend(channels.to_le_bytes());
        b.extend(rate.to_le_bytes());
        b.extend([0; 6]);
        b.extend(bits.to_le_bytes());
        b.extend(extra);
        b.extend(b"data\x04\0\0\0\x00\x40\x00\x80");
        b
    }

    #[test]
    fn reads_only_what_visioncli_records() {
        assert_eq!(samples(&wav(1, 16000, 16, b"")).unwrap(), [0.5, -1.0]);
        // CoreAudio pads the header with a FLLR chunk; odd-sized chunks have a pad byte
        assert_eq!(samples(&wav(1, 16000, 16, b"FLLR\x03\0\0\0abc\0")).unwrap(), [0.5, -1.0]);
        for bad in [wav(2, 16000, 16, b""), wav(1, 48000, 16, b""), wav(1, 16000, 32, b""), b"RIFF".to_vec(), vec![]] {
            assert!(samples(&bad).is_err());
        }
        // a size past the end of the file (a recording cut short) or a huge one must not panic
        let mut cut = wav(1, 16000, 16, b"");
        cut.truncate(cut.len() - 1);
        assert_eq!(samples(&cut).unwrap(), [0.5]);
        assert!(samples(&wav(1, 16000, 16, b"junk\xff\xff\xff\xff")).is_err());
    }
}
