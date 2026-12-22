//! Desktop control on GNOME, KDE and other Wayland desktops through the
//! xdg-desktop-portal `RemoteDesktop` portal, for Showrun's agent control.
//!
//! The helper opens one `RemoteDesktop` session with every monitor attached as
//! a `ScreenCast` stream, so absolute pointer motion has a coordinate space.
//! The person approves it once; the portal's restore token skips the dialog
//! afterwards. Commands arrive as JSON lines on stdin and each gets one JSON
//! line back on stdout, in order:
//!
//! - `{"id":1,"op":"move","stream":42,"x":10.5,"y":20}`
//! - `{"id":2,"op":"button","button":272,"pressed":true}` (Linux input codes)
//! - `{"id":3,"op":"axis","horizontal":false,"steps":3}` (positive is down or right)
//! - `{"id":4,"op":"keysym","keysym":65293,"pressed":true}`
//! - `{"id":5,"op":"screenshot"}` answers `{"id":5,"ok":true,"path":"/…/Screenshot.png"}`
//!
//! Before any command it prints `{"ready":true,"streams":[…]}`, or exits 4
//! when the person declines the dialog.

use anyhow::{Context, Result, bail};
use ashpd::desktop::remote_desktop::{
    Axis, DeviceType, KeyState, NotifyKeyboardKeysymOptions, NotifyPointerAxisDiscreteOptions,
    NotifyPointerButtonOptions, NotifyPointerMotionAbsoluteOptions, RemoteDesktop,
    SelectDevicesOptions, StartOptions,
};
use ashpd::desktop::screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType};
use ashpd::desktop::screenshot::{ScreenshotOptions, ScreenshotProxy};
use ashpd::desktop::{CreateSessionOptions, PersistMode, Session};
use serde::Deserialize;
use serde_json::json;
use std::path::Path;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    Move { stream: u32, x: f64, y: f64 },
    Button { button: i32, pressed: bool },
    Axis { horizontal: bool, steps: i32 },
    Keysym { keysym: i32, pressed: bool },
    Screenshot,
}

#[derive(Deserialize, Debug, PartialEq)]
pub struct Request {
    pub id: u64,
    #[serde(flatten)]
    pub op: Op,
}

/// Reads one command line. Errors name what was wrong, for the reply.
pub fn parse_request(line: &str) -> std::result::Result<Request, (Option<u64>, String)> {
    serde_json::from_str::<Request>(line).map_err(|error| {
        let id = serde_json::from_str::<serde_json::Value>(line)
            .ok()
            .and_then(|value| value.get("id").and_then(serde_json::Value::as_u64));
        (id, format!("bad command: {error}"))
    })
}

/// A `file://` URI from the Screenshot portal, as a path.
pub fn file_uri_to_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    let mut bytes = Vec::with_capacity(rest.len());
    let raw = rest.as_bytes();
    let mut index = 0;
    while index < raw.len() {
        if raw[index] == b'%' && index + 2 < raw.len() {
            let hex = std::str::from_utf8(&raw[index + 1..index + 3]).ok()?;
            bytes.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            bytes.push(raw[index]);
            index += 1;
        }
    }
    String::from_utf8(bytes).ok()
}

struct Desktop {
    remote: RemoteDesktop,
    session: Session<RemoteDesktop>,
    screenshot: Option<ScreenshotProxy>,
}

async fn connect(
    restore_token: Option<String>,
    persist: bool,
) -> Result<(Desktop, serde_json::Value, Option<String>)> {
    let remote = RemoteDesktop::new()
        .await
        .context("xdg-desktop-portal has no RemoteDesktop interface")?;
    let screencast = Screencast::new()
        .await
        .context("xdg-desktop-portal has no ScreenCast interface")?;
    let session = remote
        .create_session(CreateSessionOptions::default())
        .await
        .context("CreateSession failed")?;

    let mut devices =
        SelectDevicesOptions::default().set_devices(DeviceType::Keyboard | DeviceType::Pointer);
    if persist && remote.version() >= 2 {
        devices = devices.set_persist_mode(PersistMode::ExplicitlyRevoked);
        if let Some(token) = restore_token.as_deref() {
            devices = devices.set_restore_token(token);
        }
    }
    remote
        .select_devices(&session, devices)
        .await
        .context("SelectDevices request failed")?
        .response()
        .context("SelectDevices was rejected")?;

    // Every monitor, so the pointer can reach all of them. Persistence is
    // asked for on the RemoteDesktop side; the portal refuses it twice.
    screencast
        .select_sources(
            &session,
            SelectSourcesOptions::default()
                .set_cursor_mode(CursorMode::Hidden)
                .set_sources(ashpd::enumflags2::BitFlags::from(SourceType::Monitor))
                .set_multiple(true),
        )
        .await
        .context("SelectSources request failed")?
        .response()
        .context("SelectSources was rejected")?;

    let started = remote
        .start(&session, None, StartOptions::default())
        .await
        .context("Start request failed")?
        .response()?;
    if !started.devices().contains(DeviceType::Pointer) {
        bail!("the portal did not allow pointer control");
    }
    let streams: Vec<serde_json::Value> = started
        .streams()
        .iter()
        .map(|stream| {
            json!({
                "node": stream.pipe_wire_node_id(),
                "id": stream.id(),
                "position": stream.position().map(|(x, y)| [x, y]),
                "size": stream.size().map(|(w, h)| [w, h]),
            })
        })
        .collect();
    if streams.is_empty() {
        bail!("the portal shared no screens");
    }
    let token = started.restore_token().map(str::to_owned);
    let screenshot = ScreenshotProxy::new().await.ok();
    Ok((
        Desktop {
            remote,
            session,
            screenshot,
        },
        json!({ "ready": true, "streams": streams, "keyboard": started.devices().contains(DeviceType::Keyboard) }),
        token,
    ))
}

impl Desktop {
    async fn run(&self, op: Op) -> Result<serde_json::Value> {
        let state = |pressed: bool| {
            if pressed {
                KeyState::Pressed
            } else {
                KeyState::Released
            }
        };
        match op {
            Op::Move { stream, x, y } => {
                self.remote
                    .notify_pointer_motion_absolute(
                        &self.session,
                        stream,
                        x,
                        y,
                        NotifyPointerMotionAbsoluteOptions::default(),
                    )
                    .await?;
            }
            Op::Button { button, pressed } => {
                self.remote
                    .notify_pointer_button(
                        &self.session,
                        button,
                        state(pressed),
                        NotifyPointerButtonOptions::default(),
                    )
                    .await?;
            }
            Op::Axis { horizontal, steps } => {
                let axis = if horizontal {
                    Axis::Horizontal
                } else {
                    Axis::Vertical
                };
                self.remote
                    .notify_pointer_axis_discrete(
                        &self.session,
                        axis,
                        steps,
                        NotifyPointerAxisDiscreteOptions::default(),
                    )
                    .await?;
            }
            Op::Keysym { keysym, pressed } => {
                self.remote
                    .notify_keyboard_keysym(
                        &self.session,
                        keysym,
                        state(pressed),
                        NotifyKeyboardKeysymOptions::default(),
                    )
                    .await?;
            }
            Op::Screenshot => {
                let proxy = self
                    .screenshot
                    .as_ref()
                    .context("xdg-desktop-portal has no Screenshot interface")?;
                let shot = proxy
                    .screenshot(
                        None,
                        ScreenshotOptions::default()
                            .set_interactive(false)
                            .set_modal(false),
                    )
                    .await
                    .context("Screenshot request failed")?
                    .response()
                    .context("the screenshot was refused")?;
                let uri = shot.uri().as_str().to_owned();
                let path = file_uri_to_path(&uri)
                    .with_context(|| format!("unexpected screenshot address {uri}"))?;
                return Ok(json!({ "path": path }));
            }
        }
        Ok(json!({}))
    }
}

/// Runs the command loop until stdin closes.
///
/// # Errors
///
/// Returns an error when the portal session cannot be started.
pub async fn serve(token_path: &Path, persist: bool) -> Result<i32> {
    let restore_token = if persist {
        crate::token::load(token_path)
    } else {
        None
    };
    let (desktop, ready, token) = connect(restore_token, persist).await?;
    if persist && let Some(token) = token.as_deref() {
        crate::token::store(token_path, token).ok();
    }

    let mut stdout = tokio::io::stdout();
    let write = |value: serde_json::Value| format!("{value}\n");
    stdout.write_all(write(ready).as_bytes()).await?;
    stdout.flush().await?;

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let reply = match parse_request(&line) {
            Ok(request) => match desktop.run(request.op).await {
                Ok(mut value) => {
                    value["id"] = json!(request.id);
                    value["ok"] = json!(true);
                    value
                }
                Err(error) => json!({ "id": request.id, "error": format!("{error:#}") }),
            },
            Err((id, message)) => json!({ "id": id, "error": message }),
        };
        stdout.write_all(write(reply).as_bytes()).await?;
        stdout.flush().await?;
    }
    desktop.session.close().await.ok();
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_each_command() {
        assert_eq!(
            parse_request(r#"{"id":1,"op":"move","stream":42,"x":1.5,"y":2}"#).unwrap(),
            Request {
                id: 1,
                op: Op::Move {
                    stream: 42,
                    x: 1.5,
                    y: 2.0
                }
            }
        );
        assert_eq!(
            parse_request(r#"{"id":2,"op":"button","button":272,"pressed":true}"#)
                .unwrap()
                .op,
            Op::Button {
                button: 272,
                pressed: true
            }
        );
        assert_eq!(
            parse_request(r#"{"id":3,"op":"axis","horizontal":false,"steps":-2}"#)
                .unwrap()
                .op,
            Op::Axis {
                horizontal: false,
                steps: -2
            }
        );
        assert_eq!(
            parse_request(r#"{"id":4,"op":"keysym","keysym":65293,"pressed":false}"#)
                .unwrap()
                .op,
            Op::Keysym {
                keysym: 65293,
                pressed: false
            }
        );
        assert_eq!(
            parse_request(r#"{"id":5,"op":"screenshot"}"#).unwrap().op,
            Op::Screenshot
        );
    }

    #[test]
    fn names_the_command_that_was_wrong() {
        let (id, message) = parse_request(r#"{"id":9,"op":"fly"}"#).unwrap_err();
        assert_eq!(id, Some(9));
        assert!(message.contains("bad command"));
        assert_eq!(parse_request("nonsense").unwrap_err().0, None);
    }

    #[test]
    fn turns_screenshot_addresses_into_paths() {
        assert_eq!(
            file_uri_to_path("file:///home/me/Pictures/Screenshot%20from%202026.png").as_deref(),
            Some("/home/me/Pictures/Screenshot from 2026.png")
        );
        assert_eq!(file_uri_to_path("https://example.com/a.png"), None);
    }
}
