//! WAV-RIFF/data-Längenkorrektur (§14) — reine Funktion, Unit-getestet.
//!
//! Warum: Streamend erzeugte WAVs (eSpeak `--stdout`) können deklarierte
//! Längen 0 oder falsch hinterlassen. HTMLAudio liefert dann `Infinity` als
//! Dauer und KEINE echten `ended`-Events — die TTS-Queue würde hängen
//! (keine simulierten Dauern erlaubt, §13). Korrektur: RIFF-Größe =
//! Dateilänge-8, data-Größe = tatsächliche Payload-Bytes; Dauer aus byteRate.

use crate::error::IpcError;

pub struct FixedWav {
    pub data: Vec<u8>,
    pub duration_ms: Option<u64>,
}

fn u32_at(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

fn put_u32(bytes: &mut [u8], offset: usize, value: u32) {
    bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

/// Erste Position des 4-Byte-Markers ab `from` (lineare Suche — robust gegen
/// Chunk-Größen 0, die ein korrektes Chunk-Walkern unmöglich machen würden).
fn find_marker(bytes: &[u8], marker: &[u8; 4], from: usize) -> Option<usize> {
    if bytes.len() < from + 4 {
        return None;
    }
    bytes[from..]
        .windows(4)
        .position(|w| w == marker)
        .map(|p| from + p)
}

/// Chunk-Walk über die DEKLARIERTEN Größen, Fallback auf den Linearscan.
///
/// Befund 11.11.: Der reine Linearscan fand das 4-Byte-Muster auch INNEN eines
/// LIST/INFO-Chunks (oder in den Audio-Bytes selbst) und setzte den Offset dann
/// falsch — als „data" deklariert wurden so Metadaten, und die Dauer wurde aus
/// Unsinn berechnet. Der Walk folgt den Chunk-Größen (word-aligned); bricht er
/// ab (Größe 0, wie eSpeak sie schreibt), gilt weiter der robuste Scan.
fn find_chunk(bytes: &[u8], marker: &[u8; 4]) -> Option<usize> {
    let mut offset = 12;
    while offset + 8 <= bytes.len() {
        if &bytes[offset..offset + 4] == marker {
            return Some(offset);
        }
        let size = u32_at(bytes, offset + 4) as usize;
        if size == 0 {
            break; // defekte Größe — Walk unmöglich
        }
        offset += 8 + size + (size % 2);
    }
    find_marker(bytes, marker, 12)
}

pub fn fix_wav(mut input: Vec<u8>) -> Result<FixedWav, IpcError> {
    if input.len() < 44 || &input[0..4] != b"RIFF" || &input[8..12] != b"WAVE" {
        return Err(IpcError::provider("engine returned no valid WAV data"));
    }
    let data_off = find_chunk(&input, b"data")
        .ok_or_else(|| IpcError::provider("WAV stream without data chunk"))?;
    let data_start = data_off + 8;
    if data_start > input.len() {
        return Err(IpcError::provider("WAV data chunk is truncated"));
    }
    // byteRate aus dem fmt-Chunk (Offset fmt+16); fehlt er, bleibt die Dauer
    // unbekannt (None) — ehrlich, statt zu raten.
    let byte_rate = find_chunk(&input, b"fmt ").and_then(|f| {
        if f + 20 <= input.len() {
            Some(u32_at(&input, f + 16))
        } else {
            None
        }
    });

    // Deklarierte data-Größe nur übernehmen, wenn sie plausibel ist: eSpeak
    // schreibt 0, und ein Trailer/Chunk NACH data würde sonst als Audio
    // deklariert (Befund 11.11.).
    let declared = u32_at(&input, data_off + 4) as usize;
    let remaining = input.len() - data_start;
    let data_len = if declared == 0 || declared > remaining {
        remaining
    } else {
        declared
    };
    put_u32(&mut input, data_off + 4, data_len as u32);
    // Länge VOR dem &mut-Aufruf berechnen ( Borrow-Checker: kein gleichzeitiger
    // &mut input + input.len() im Argument).
    let riff_len = (input.len() - 8) as u32;
    put_u32(&mut input, 4, riff_len);

    let duration_ms = byte_rate
        .filter(|r| *r > 0)
        .map(|r| data_len as u64 * 1000 / r as u64);
    Ok(FixedWav {
        data: input,
        duration_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Kanonischer PCM-Header: fmt-Chunk (16 Bytes, byteRate an Offset 28),
    /// data-Chunk ab Offset 36 mit DEFEKTER Länge 0 + Payload.
    fn fake_wav(payload: &[u8], byte_rate: u32) -> Vec<u8> {
        let mut w = Vec::new();
        w.extend_from_slice(b"RIFF");
        w.extend_from_slice(&0u32.to_le_bytes()); // defekte RIFF-Größe
        w.extend_from_slice(b"WAVE");
        w.extend_from_slice(b"fmt ");
        w.extend_from_slice(&16u32.to_le_bytes());
        w.extend_from_slice(&1u16.to_le_bytes()); // PCM
        w.extend_from_slice(&1u16.to_le_bytes()); // mono
        w.extend_from_slice(&22050u32.to_le_bytes()); // sampleRate
        w.extend_from_slice(&byte_rate.to_le_bytes()); // byteRate
        w.extend_from_slice(&2u16.to_le_bytes()); // blockAlign
        w.extend_from_slice(&16u16.to_le_bytes()); // bits
        w.extend_from_slice(b"data");
        w.extend_from_slice(&0u32.to_le_bytes()); // defekte data-Größe
        w.extend_from_slice(payload);
        w
    }

    #[test]
    fn fixes_zero_lengths_and_computes_duration() {
        let payload = vec![7u8; 3200];
        let fixed = fix_wav(fake_wav(&payload, 32000)).expect("muss reparieren");
        assert_eq!(u32_at(&fixed.data, 4), fixed.data.len() as u32 - 8);
        let data_off = find_marker(&fixed.data, b"data", 12).unwrap();
        assert_eq!(u32_at(&fixed.data, data_off + 4), 3200);
        assert_eq!(
            fixed.duration_ms,
            Some(100),
            "3200 Bytes @ 32000 B/s = 100 ms"
        );
    }

    #[test]
    fn list_chunk_mit_data_muster_wird_nicht_als_payload_gelesen() {
        // LIST/INFO-Chunk, dessen INHALT die Bytes "data" trägt: der alte
        // Linearscan setzte den Offset dorthin und deklarierte Metadaten plus
        // den echten data-Header als Audio (Befund 11.11.).
        let mut w = Vec::new();
        w.extend_from_slice(b"RIFF");
        w.extend_from_slice(&0u32.to_le_bytes());
        w.extend_from_slice(b"WAVE");
        w.extend_from_slice(b"fmt ");
        w.extend_from_slice(&16u32.to_le_bytes());
        w.extend_from_slice(&1u16.to_le_bytes()); // PCM
        w.extend_from_slice(&1u16.to_le_bytes()); // mono
        w.extend_from_slice(&22050u32.to_le_bytes()); // sampleRate
        w.extend_from_slice(&32000u32.to_le_bytes()); // byteRate
        w.extend_from_slice(&2u16.to_le_bytes()); // blockAlign
        w.extend_from_slice(&16u16.to_le_bytes()); // bits
        w.extend_from_slice(b"LIST");
        w.extend_from_slice(&8u32.to_le_bytes());
        w.extend_from_slice(b"dataINFO");
        w.extend_from_slice(b"data");
        w.extend_from_slice(&0u32.to_le_bytes()); // defekte Länge
        w.extend_from_slice(&[3u8; 40]); // echte Payload

        let fixed = fix_wav(w).expect("muss reparieren");
        let data_off = find_chunk(&fixed.data, b"data").expect("data-Chunk");
        assert_eq!(
            u32_at(&fixed.data, data_off + 4),
            40,
            "nur die echte Payload, nicht die LIST-Metadaten"
        );
        assert_eq!(fixed.duration_ms, Some(40 * 1000 / 32000));
    }

    #[test]
    fn rejects_non_wav() {
        assert!(fix_wav(vec![0u8; 10]).is_err());
        assert!(fix_wav(b"not a riff file at all, sorry!".to_vec()).is_err());
    }

    #[test]
    fn missing_fmt_yields_no_duration_but_valid_file() {
        let mut w = Vec::new();
        w.extend_from_slice(b"RIFF");
        w.extend_from_slice(&0u32.to_le_bytes());
        w.extend_from_slice(b"WAVE");
        // direkt data-Chunk, kein fmt
        w.extend_from_slice(b"data");
        w.extend_from_slice(&0u32.to_le_bytes());
        w.extend_from_slice(&[1u8; 40]);
        // Header < 44? RIFF(4)+size(4)+WAVE(4)+data(8)+40 = 60 ≥ 44 ✓
        let fixed = fix_wav(w).expect("data reicht");
        assert_eq!(
            fixed.duration_ms, None,
            "ohne fmt keine Dauer — ehrlich None"
        );
        assert_eq!(u32_at(&fixed.data, 4), fixed.data.len() as u32 - 8);
    }
}
