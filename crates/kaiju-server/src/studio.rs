//! What `/studio` needs from the server: the authored clips in `content/animations/<model>/<clip>.json`,
//! and the motion co-pilot. Reading is open, because the TV plays the clips. Writing and the co-pilot need
//! `--studio` and a page that this server served itself.

use std::path::Path;

use axum::extract::{DefaultBodyLimit, Path as UrlPath, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::{lock, AppState};

const MAX_BYTES: usize = 8 * 1024 * 1024;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/studio/status", get(status))
        .route("/api/studio/animations", get(list))
        .route("/api/studio/animations/{model}/{clip}", get(read).post(write).delete(remove))
        .route("/api/studio/ai-assist", post(assist))
        .layer(DefaultBodyLimit::max(MAX_BYTES))
}

type Res<T> = Result<T, (StatusCode, String)>;

fn fail((code, message): (StatusCode, String)) -> Response {
    (code, Json(json!({ "error": message }))).into_response()
}

/// Letters, digits, `_` and `-`: nothing that could leave the folder.
fn name_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 48 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// Another website open in the same browser must not be able to write files here.
fn allowed(app: &AppState, h: &HeaderMap) -> Res<()> {
    if !app.0.cfg.studio {
        return Err((StatusCode::FORBIDDEN, "start the server with --studio to save clips here".into()));
    }
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let origin = h.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    match origin.map(|o| o.split_once("://").map_or(o, |x| x.1)) {
        Some(o) if o != host => Err((StatusCode::FORBIDDEN, "not from this page".into())),
        _ => Ok(()),
    }
}

async fn status(State(app): State<AppState>) -> Json<Value> {
    Json(json!({ "save": app.0.cfg.studio, "ai": app.0.cfg.studio && ai::ready() }))
}

fn load(path: &Path) -> Option<Value> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    check(&v).map_err(|e| tracing::warn!("{} is not a clip: {e}", path.display())).ok()?;
    Some(v)
}

/// Every clip, by model and name.
async fn list(State(app): State<AppState>) -> Json<Value> {
    let mut models = Map::new();
    for dir in std::fs::read_dir(&app.0.cfg.animations_dir).into_iter().flatten().flatten() {
        let model = dir.file_name().to_string_lossy().into_owned();
        if !name_ok(&model) {
            continue;
        }
        let mut clips = Map::new();
        for f in std::fs::read_dir(dir.path()).into_iter().flatten().flatten() {
            let file = f.file_name().to_string_lossy().into_owned();
            if let Some(clip) = file.strip_suffix(".json").filter(|c| name_ok(c))
                && let Some(v) = load(&f.path())
            {
                clips.insert(clip.into(), v);
            }
        }
        if !clips.is_empty() {
            models.insert(model, clips.into());
        }
    }
    Json(json!({ "models": models }))
}

async fn read(State(app): State<AppState>, UrlPath((model, clip)): UrlPath<(String, String)>) -> Response {
    if name_ok(&model)
        && name_ok(&clip)
        && let Some(v) = load(&app.0.cfg.animations_dir.join(&model).join(format!("{clip}.json")))
    {
        return Json(v).into_response();
    }
    fail((StatusCode::NOT_FOUND, "no such clip".into()))
}

/// The shape the TV relies on. Everything else in the file is the studio's business.
fn check(v: &Value) -> Result<(), String> {
    let text = |k: &str| v[k].as_str().filter(|s| name_ok(s)).ok_or(format!("`{k}` is missing or has odd characters"));
    text("modelId")?;
    text("clipName")?;
    let duration = v["duration"].as_f64().filter(|d| *d > 0.0 && *d <= 60.0).ok_or("`duration` has to be between 0 and 60 seconds")?;
    let keys = v["keyframes"].as_array().ok_or("`keyframes` is missing")?;
    if keys.is_empty() || keys.len() > 400 {
        return Err("a clip has 1 to 400 keyframes".into());
    }
    let mut last = -1.0;
    for k in keys {
        let t = k["time"].as_f64().ok_or("a keyframe has no `time`")?;
        if t <= last || t < 0.0 || t > duration + 1e-6 {
            return Err(format!("keyframe at {t} s is out of order or outside the clip"));
        }
        last = t;
        for (name, b) in k["bones"].as_object().ok_or("a keyframe has no `bones`")? {
            let nums = |k: &str, n: usize| b[k].as_array().is_some_and(|a| a.len() == n && a.iter().all(Value::is_number));
            if !nums("rotQuat", 4) || (!b["posDelta"].is_null() && !nums("posDelta", 3)) {
                return Err(format!("bone `{name}` needs four numbers in `rotQuat`"));
            }
        }
        if !k["deformers"].as_object().is_none_or(|d| d.values().all(Value::is_number)) {
            return Err("deformer weights are numbers".into());
        }
    }
    match &v["deformDefinitions"] {
        Value::Null => Ok(()),
        Value::Array(a) if a.len() <= 32 && a.iter().all(|d| d["name"].is_string() && d["meshName"].is_string()) => Ok(()),
        _ => Err("`deformDefinitions` is a list of at most 32 named zones".into()),
    }
}

/// Tell every TV, so an open `/tv` plays the new version at once.
fn announce(app: &AppState, model: &str, clip: &str) {
    let text = json!({ "type": "animation", "model": model, "clip": clip }).to_string();
    for room in lock(&app.0.rooms).values() {
        let _ = room.side.send(text.clone().into());
    }
}

async fn write(State(app): State<AppState>, UrlPath((model, clip)): UrlPath<(String, String)>, h: HeaderMap, Json(v): Json<Value>) -> Response {
    let save = || -> Res<()> {
        allowed(&app, &h)?;
        let bad = |m: String| (StatusCode::BAD_REQUEST, m);
        check(&v).map_err(bad)?;
        if v["modelId"] != model.as_str() || v["clipName"] != clip.as_str() {
            return Err(bad("the clip is for another model or has another name".into()));
        }
        let dir = app.0.cfg.animations_dir.join(&model);
        let path = dir.join(format!("{clip}.json"));
        let body = serde_json::to_string_pretty(&v).map_err(|e| bad(e.to_string()))? + "\n";
        // Never a half-written file, whatever happens in between.
        let draft = dir.join(format!(".{clip}.tmp"));
        std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&draft, body)).and_then(|()| std::fs::rename(&draft, &path)).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
    };
    match save() {
        Ok(()) => {
            announce(&app, &model, &clip);
            Json(json!({ "ok": true })).into_response()
        }
        Err(e) => fail(e),
    }
}

/// Take a clip out of the game: the procedural motion takes over again.
async fn remove(State(app): State<AppState>, UrlPath((model, clip)): UrlPath<(String, String)>, h: HeaderMap) -> Response {
    if let Err(e) = allowed(&app, &h) {
        return fail(e);
    }
    if !name_ok(&model) || !name_ok(&clip) || std::fs::remove_file(app.0.cfg.animations_dir.join(&model).join(format!("{clip}.json"))).is_err() {
        return fail((StatusCode::NOT_FOUND, "no such clip".into()));
    }
    announce(&app, &model, &clip);
    Json(json!({ "ok": true })).into_response()
}

// ------------------------------------------------------------------ motion co-pilot

#[derive(Debug, Deserialize)]
struct Ask {
    prompt: String,
    /// The clip as it stands, with bone turns in degrees from the rest pose, so that it reads like a pose sheet.
    clip: Value,
    bones: Vec<String>,
    deformers: Vec<String>,
}

/// Changes to a clip. Lists instead of maps: the API's schemas know no free keys.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "studio-ai", derive(schemars::JsonSchema))]
struct Patch {
    /// One or two plain sentences on what was changed.
    summary: String,
    /// Keyframes to add, or to change where one already sits at that time. Leave out what stays the same.
    keyframes: Vec<PatchKey>,
    /// Only if the feel of the transitions should change.
    transition: Option<PatchTransition>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "studio-ai", derive(schemars::JsonSchema))]
struct PatchKey {
    /// Seconds from the start of the clip.
    time: f64,
    bones: Vec<PatchBone>,
    deformers: Vec<PatchDeformer>,
}
/// Extra turn on top of what the clip does with this bone at that time, in degrees about the bone's own axes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "studio-ai", derive(schemars::JsonSchema))]
struct PatchBone {
    bone: String,
    x: f64,
    y: f64,
    z: f64,
}
/// The weight itself, 0 to 1 (up to 1.5 for an exaggerated pose).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "studio-ai", derive(schemars::JsonSchema))]
struct PatchDeformer {
    name: String,
    weight: f64,
}
/// Percentages 0 to 60, lags in milliseconds 0 to 600.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "studio-ai", derive(schemars::JsonSchema))]
struct PatchTransition {
    anticipation_pct: f64,
    overshoot_pct: f64,
    spine_ms: f64,
    neck_ms: f64,
    arms_ms: f64,
    wings_ms: f64,
    tail_ms: f64,
}

/// What came back is only used if every name exists and every number is one a body can do.
fn validate(p: &Patch, ask: &Ask) -> Result<(), String> {
    let duration = ask.clip["duration"].as_f64().unwrap_or(60.0);
    if p.keyframes.len() > 60 {
        return Err("too many keyframes".into());
    }
    for k in &p.keyframes {
        if !(0.0..=duration + 1e-6).contains(&k.time) {
            return Err(format!("a keyframe at {} s is outside the clip", k.time));
        }
        for b in &k.bones {
            if !ask.bones.contains(&b.bone) {
                return Err(format!("there is no bone `{}`", b.bone));
            }
            if [b.x, b.y, b.z].iter().any(|d| !d.is_finite() || d.abs() > 180.0) {
                return Err(format!("`{}` is turned too far", b.bone));
            }
        }
        for d in &k.deformers {
            if !ask.deformers.contains(&d.name) {
                return Err(format!("there is no deformer `{}`", d.name));
            }
            if !(-0.5..=1.5).contains(&d.weight) {
                return Err(format!("`{}` is out of range", d.name));
            }
        }
    }
    if let Some(t) = &p.transition {
        let pct = [t.anticipation_pct, t.overshoot_pct].iter().all(|v| (0.0..=60.0).contains(v));
        if !pct || ![t.spine_ms, t.neck_ms, t.arms_ms, t.wings_ms, t.tail_ms].iter().all(|v| (0.0..=600.0).contains(v)) {
            return Err("the transition is out of range".into());
        }
    }
    Ok(())
}

async fn assist(State(app): State<AppState>, h: HeaderMap, Json(ask): Json<Ask>) -> Response {
    if let Err(e) = allowed(&app, &h) {
        return fail(e);
    }
    if !ai::ready() {
        return fail((StatusCode::SERVICE_UNAVAILABLE, "no ANTHROPIC_API_KEY: the co-pilot is off, everything else works".into()));
    }
    if ask.prompt.trim().is_empty() || ask.prompt.len() > 2000 {
        return fail((StatusCode::BAD_REQUEST, "say what to change, in up to 2000 characters".into()));
    }
    match ai::patch(&ask).await.and_then(|p| validate(&p, &ask).map(|()| p)) {
        Ok(p) => Json(json!({ "patch": p })).into_response(),
        Err(e) => {
            tracing::warn!("co-pilot: {e}");
            fail((StatusCode::BAD_GATEWAY, e))
        }
    }
}

#[cfg(feature = "studio-ai")]
mod ai {
    use anthropic::types::messages::{EffortLevel, MessageCreateParams, MessageParam, OutputConfig};

    use super::{Ask, Patch};

    const SYSTEM: &str = "You are the lead animator on a game about eighty-metre monsters and the mechs that fight them. \
        You are given one animation clip and a request, and you answer with the smallest patch that fulfils it. \
        The clip lists its keyframes with bone rotations in degrees from the rest pose and deformer weights. \
        Bone rotations in your patch are added to what the clip does at that time; deformer weights replace it. \
        Between keyframes the studio eases by itself, so set only the poses that matter, and bring a pose that you \
        push back to where it was with a later keyframe. Mass moves slowly: a blink takes 0.12 to 0.2 seconds, a \
        heavy wind-up half a second or more. Keep the feet and hips still unless you are asked to move them. Use \
        only the bones and deformers that are listed. If something asked for has no deformer, do what the bones \
        allow and say so in the summary.";

    pub fn ready() -> bool {
        std::env::var("ANTHROPIC_API_KEY").is_ok_and(|k| !k.trim().is_empty())
    }

    pub async fn patch(ask: &Ask) -> Result<Patch, String> {
        let client = anthropic::Client::from_env().map_err(|e| e.to_string())?;
        let model = std::env::var("KAIJU_AI_MODEL").unwrap_or_else(|_| "claude-opus-5-6".into());
        let text = format!("Clip:\n{}\n\nBones: {}\nDeformers: {}\n\nRequest: {}", ask.clip, ask.bones.join(", "), ask.deformers.join(", "), ask.prompt.trim());
        let params = MessageCreateParams::new(model, [MessageParam::user(text)], 16000).system(SYSTEM).output_config(OutputConfig::new().effort(EffortLevel::Medium));
        let reply = client.messages().parse::<Patch>(params).await.map_err(|e| e.to_string())?;
        reply.parsed_output.map_err(|e| format!("no usable answer: {e}"))
    }
}

#[cfg(not(feature = "studio-ai"))]
mod ai {
    pub fn ready() -> bool {
        false
    }
    pub async fn patch(_: &super::Ask) -> Result<super::Patch, String> {
        Err("this build has no co-pilot".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask() -> Ask {
        Ask { prompt: "blink".into(), clip: json!({ "duration": 2.0 }), bones: vec!["Head".into()], deformers: vec!["eye_blink".into()] }
    }
    fn patch(bone: &str, x: f64, deformer: &str, weight: f64, time: f64) -> Patch {
        Patch { summary: String::new(), keyframes: vec![PatchKey { time, bones: vec![PatchBone { bone: bone.into(), x, y: 0.0, z: 0.0 }], deformers: vec![PatchDeformer { name: deformer.into(), weight }] }], transition: None }
    }

    #[test]
    fn a_patch_may_only_touch_what_is_there() {
        assert!(validate(&patch("Head", 10.0, "eye_blink", 1.0, 0.5), &ask()).is_ok());
        for bad in [patch("Tail", 10.0, "eye_blink", 1.0, 0.5), patch("Head", 400.0, "eye_blink", 1.0, 0.5), patch("Head", 1.0, "wing_spread", 1.0, 0.5), patch("Head", 1.0, "eye_blink", 9.0, 0.5), patch("Head", 1.0, "eye_blink", 1.0, 3.0)] {
            assert!(validate(&bad, &ask()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn clip_names_stay_in_their_folder() {
        assert!(name_ok("volt_shrike") && name_ok("attack-2"));
        for bad in ["", "..", "a/b", "A", "a.json", ".tmp"] {
            assert!(!name_ok(bad), "{bad}");
        }
    }
}
