// Binary-Entry: verhindert Konsolenfenster unter Windows (Release).
// Die gesamte Logik liegt in lib.rs (`cactus_app_lib::run`).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    cactus_app_lib::run()
}
