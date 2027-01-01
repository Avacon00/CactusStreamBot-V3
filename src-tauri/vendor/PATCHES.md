# Desktop dependency patches

These are desktop build sources from crates.io. Upstream licenses are included.
Cargo Audit does not reliably cover local path dependencies. Check the original
versions against RustSec on each update and remove the patches as upstream
releases become compatible. The SQLx patch is documented separately in sqlx-sqlite.

* GTK 3 requires GLib 0.18. Backport RUSTSEC-2024-0429 in variant_iter.rs
  by passing the C output pointer through a mutable reference. The Linux
  regression test exercises both directions of iteration.
* glib-macros and gtk3-macros use proc-macro-error3 in place of the abandoned
  proc-macro-error. Upstream test and benchmark targets are omitted.
* The three Tauri plugins use zbus 6 on Linux/BSD instead of the obsolete
  zbus 5 support crates. Use the async API with block_on at synchronous
  boundaries and a MessageStream on the notification listener thread.
  These copies target the desktop app only.
* The bot uses time. serde_with still resolves optional chrono into Cargo.lock
  (RUSTSEC-2026-0543). CI checks the full feature and target graph separately.

## Original .crate archives (SHA-256)

~~~
233daaf6e83ae6a12a52055f568f9d7cf4671dabb78ff9560ab6da230ce00ee5  glib-0.18.5.crate
0bb0228f477c0900c880fd78c8759b95c7636dbd7842707f49e132378aa2acdc  glib-macros-0.18.5.crate
52ff3c5b21f14f0736fed6dcfc0bfb4225ebf5725f3c0209edeec181e4d73e9d  gtk3-macros-0.18.2.crate
14a226bfb8189ec4ab2c1936e66330ad06c44d9f6c54a674338208491dee177f  tauri-plugin-notification-2.8.1.crate
54592c6718b42ab198bf11bda6a428a3553ca2f2f8e506df56f6a063ec328331  tauri-plugin-opener-2.7.3.crate
726b6da0dd5bd1344f84f4108a622c07d01923baacb5c803a605189672c5352f  tauri-plugin-single-instance-2.5.5.crate
~~~
