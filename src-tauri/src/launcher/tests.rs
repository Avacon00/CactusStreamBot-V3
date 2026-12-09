use super::*;

#[test]
fn creator_web_targets_accept_https_and_reject_local_schemes_and_credentials() {
    assert_eq!(
        web_url("https://example.org/creator").unwrap().host_str(),
        Some("example.org")
    );
    for invalid in [
        "http://example.org",
        "file:///tmp/example",
        "javascript:alert(1)",
        "https://user:password@example.org",
    ] {
        assert!(web_url(invalid).is_err(), "{invalid}");
    }
}

#[test]
fn twitch_target_is_limited_to_a_normalized_channel_login() {
    assert_eq!(
        twitch_manager_url("mein_kanal").unwrap().as_str(),
        "https://dashboard.twitch.tv/u/mein_kanal/stream-manager"
    );
    for invalid in ["", "../another", "me?test", "a%2fb", "mein-kanal"] {
        assert!(twitch_manager_url(invalid).is_err(), "{invalid}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn waterfox_flatpak_is_a_selectable_browser() {
    assert!(platform::known(
        "waterfox:net.waterfox.waterfox.desktop",
        ChoiceKind::Browser
    ));
    assert!(!platform::known(
        "waterfox:net.waterfox.waterfox.desktop",
        ChoiceKind::Program
    ));
}

#[test]
fn saved_launcher_roundtrip_excludes_unapproved_native_paths_from_ui_config() {
    let dir = std::env::temp_dir().join(format!("cactus-launcher-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("creator-shortcuts.json");
    let mut data = LocalData::default();
    data.prefs.entries.push(Entry {
        id: "entry-1".into(),
        name: "Creator".into(),
        icon: Icon::Link,
        target: Target::Web {
            url: "https://example.org".into(),
            browser: None,
        },
    });
    data.prefs.default_browser = Some(Browser::System);
    write_data(&path, &data).unwrap();
    let read = read_data(&path).unwrap();
    assert_eq!(read.prefs.entries[0].name, "Creator");
    assert_eq!(read.prefs.entries[0].id, "entry-1");
    assert!(matches!(read.prefs.default_browser, Some(Browser::System)));
    assert!(!path.with_extension("tmp").exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn launcher_rejects_duplicate_ids_and_wrong_kind_native_choices() {
    let entry = Entry {
        id: "entry-1".into(),
        name: "Clip".into(),
        icon: Icon::Link,
        target: Target::App {
            app_id: "browser-1".into(),
        },
    };
    let data = LocalData {
        files: vec![ApprovedFile {
            id: "browser-1".into(),
            kind: ChoiceKind::Browser,
            name: "Browser".into(),
            path: PathBuf::from("/private/browser"),
        }],
        ..Default::default()
    };
    assert!(validate_prefs(
        &Prefs {
            entries: vec![entry.clone()],
            default_browser: None
        },
        &data
    )
    .is_err());
    let web = Entry {
        target: Target::Web {
            url: "https://example.org".into(),
            browser: None,
        },
        ..entry
    };
    assert!(validate_prefs(
        &Prefs {
            entries: vec![web.clone(), web],
            default_browser: None
        },
        &data
    )
    .is_err());
}
