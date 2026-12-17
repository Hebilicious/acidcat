use crate::facts_generated::capnp_facts::{MAX_TIMESTAMP_MS, MIN_TIMESTAMP_MS};

const DAY_MS: i64 = 86_400_000;
const EPOCH_DAY: i64 = 719_468;
const ERA_DAYS: i64 = 146_097;

pub(super) fn parse(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.len() != 24
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'.'
        || bytes[23] != b'Z'
    {
        return None;
    }
    let digits = |start: usize, len: usize| {
        bytes[start..start + len].iter().try_fold(0_i64, |n, b| {
            b.is_ascii_digit().then(|| n * 10 + i64::from(b - b'0'))
        })
    };
    let (mut y, mut m, d) = (digits(0, 4)?, digits(5, 2)?, digits(8, 2)?);
    let (h, min, s, ms) = (
        digits(11, 2)?,
        digits(14, 2)?,
        digits(17, 2)?,
        digits(20, 3)?,
    );
    let last = match m {
        2 if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    if d == 0 || d > last || h > 23 || min > 59 || s > 59 {
        return None;
    }
    if m <= 2 {
        y -= 1;
        m += 12;
    }
    let days = 365 * y + y.div_euclid(4) - y.div_euclid(100)
        + y.div_euclid(400)
        + (153 * (m - 3) + 2) / 5
        + d
        - 1
        - EPOCH_DAY;
    Some(days * DAY_MS + ((h * 60 + min) * 60 + s) * 1000 + ms)
}

pub(super) fn format(ms: i64) -> Option<String> {
    if !(MIN_TIMESTAMP_MS..=MAX_TIMESTAMP_MS).contains(&ms) {
        return None;
    }
    let days = ms.div_euclid(DAY_MS) + EPOCH_DAY;
    let clock = ms.rem_euclid(DAY_MS);
    let era = days.div_euclid(ERA_DAYS);
    let day = days.rem_euclid(ERA_DAYS);
    let mut year = (day - day / 1460 + day / 36524 - day / 146096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let mut month = (5 * day + 2) / 153;
    let day = day - (153 * month + 2) / 5 + 1;
    year += era * 400;
    month += 3;
    if month > 12 {
        year += 1;
        month -= 12;
    }
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        clock / 3600000,
        clock / 60000 % 60,
        clock / 1000 % 60,
        clock % 1000
    ))
}

#[test]
fn typed_timestamps() {
    #[derive(serde::Deserialize)]
    struct Cases {
        milliseconds: std::collections::HashMap<String, i64>,
        text: Vec<String>,
        invalid: Vec<i64>,
    }
    let cases: Cases = serde_json::from_str(include_str!(
        "../../../../../test-support/capnp-timestamps.json"
    ))
    .unwrap();
    for (text, ms) in cases.milliseconds {
        assert_eq!(parse(&text), Some(ms), "{text}");
        assert_eq!(format(ms), Some(text));
    }
    for text in cases.text {
        assert_eq!(parse(&text), None, "{text}");
    }
    for ms in cases.invalid {
        assert_eq!(format(ms), None);
    }
}
