//! UTC wire formats shared by the gateway, credentials and backups.
use time::{macros::format_description, OffsetDateTime};

pub fn unix_ms() -> i64 {
    (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}

pub fn utc_timestamp() -> String {
    OffsetDateTime::now_utc()
        .format(format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:9]+00:00"
        ))
        .expect("UTC timestamp fits in a String")
}

pub fn backup_stamp() -> String {
    OffsetDateTime::now_utc()
        .format(format_description!(
            "[year][month][day]T[hour][minute][second]Z"
        ))
        .expect("UTC file name fits in a String")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compatible_with_existing_backups() {
        let stamp = backup_stamp();
        assert_eq!(stamp.len(), 16);
        assert!(stamp.ends_with('Z'));
        assert_eq!(&stamp[8..9], "T");
        let timestamp = utc_timestamp();
        assert!(timestamp.ends_with("+00:00"));
        assert_eq!(timestamp.len(), 35);
        assert!(unix_ms() > 1_600_000_000_000);
    }
}
