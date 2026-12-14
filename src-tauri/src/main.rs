// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

fn main() -> ExitCode {
    // Before any thread starts: fewer malloc arenas keep less freed memory (#170).
    sextant_lib::malloc::limit_arenas();
    // `sextant mcp`: the stdio proxy to the MCP server of the running application, without a window or Tauri.
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "mcp") {
        return sextant_lib::mcp_proxy::run();
    }
    // Still before any thread: WebKit's DMA-BUF renderer off on NVIDIA (an empty window before 495, #278; a
    // descriptor leak that froze the window, #428), and room for descriptors the web process inherits (ADR-0174).
    sextant_lib::webkit::disable_dmabuf_on_nvidia();
    sextant_lib::webkit::raise_open_file_limit();
    // Still before any thread: exec auth plugins without a console window on Windows (#288).
    sextant_core::kubeconfig::exec_mode::hide_plugin_consoles();
    sextant_lib::run();
    ExitCode::SUCCESS
}
