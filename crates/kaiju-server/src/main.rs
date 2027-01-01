//! `cargo run -p kaiju-server` — serves the game on the LAN.
//!
//! Options (all optional): `--port 8080`, `--root <repo dir>`, `--turn-ms N`, `--climax-ms N`,
//! `--pick-ms N`, `--briefing-ms N` (dev overrides for the timers in content/), `--seed N` (fixed room seed).
//! `--studio` lets the animation studio at `/studio` save clips into `content/animations/`. With
//! `ANTHROPIC_API_KEY` set it also turns on the studio's motion co-pilot (`KAIJU_AI_MODEL` picks the model).

use std::path::PathBuf;

use kaiju_server::{serve, AppState, ServerConfig};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().init();
    let mut args = std::env::args().skip(1);
    let mut port: u16 = 8080;
    let mut root = PathBuf::from(".");
    let (mut turn, mut climax, mut pick, mut briefing, mut seed) = (None, None, None, None, None);
    let mut studio = false;
    while let Some(a) = args.next() {
        let mut val = || args.next().unwrap_or_default();
        match a.as_str() {
            "--port" => port = val().parse().unwrap_or(port),
            "--studio" => studio = true,
            "--root" => root = PathBuf::from(val()),
            "--turn-ms" => turn = val().parse().ok(),
            "--climax-ms" => climax = val().parse().ok(),
            "--pick-ms" => pick = val().parse().ok(),
            "--briefing-ms" => briefing = val().parse().ok(),
            "--seed" => seed = val().parse().ok(),
            other => {
                eprintln!("unknown option `{other}`");
                std::process::exit(2);
            }
        }
    }
    let mut cfg = ServerConfig::for_root(&root);
    cfg.turn_ms = turn;
    cfg.climax_ms = climax;
    cfg.pick_ms = pick;
    cfg.briefing_ms = briefing;
    cfg.seed = seed;
    cfg.studio = studio;
    let app = match AppState::new(cfg.clone()) {
        Ok(app) => app,
        Err(e) => {
            eprintln!("content failed to load:\n{e}");
            std::process::exit(1);
        }
    };
    if !cfg.web_dir.join("tv.html").exists() {
        tracing::warn!("{} has no build yet — run `npm run build` in web/", cfg.web_dir.display());
    }
    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("cannot bind port {port}: {e}");
            std::process::exit(1);
        }
    };
    tracing::info!("KAIJU CREW server on http://localhost:{port}/  (open it on the TV)");
    if let Err(e) = serve(listener, app).await {
        eprintln!("server error: {e}");
    }
}
