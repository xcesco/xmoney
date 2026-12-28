// Prevents the console window on the Windows release build.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    xmoney_desktop::run();
}