use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::fmt::Display;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use x11rb::connection::{Connection, RequestConnection};
use x11rb::errors::ReplyError;
use x11rb::protocol::randr::{ConnectionExt as _, Mode, ModeInfo, Rotation};
use x11rb::protocol::xproto::{
    Atom, AtomEnum, ChangeWindowAttributesAux, ClientMessageEvent, CloseDown, ConfigureWindowAux,
    ConnectionExt as _, EventMask, ImageFormat, ImageOrder, InputFocus, MapState, PropMode,
    StackMode, Window,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::protocol::{ErrorKind, Event};
use x11rb::rust_connection::{DefaultStream, RustConnection};
use x11rb::wrapper::ConnectionExt as _;
use xkeysym::Keysym;

use crate::action::MAX_SIZE;
use crate::family::{DisplayError, Point};

const AUTH_PROTOCOL: &[u8] = b"MIT-MAGIC-COOKIE-1";
const XTEST: &str = "XTEST";
const NO_SYMBOL: u32 = 0;
const WM_PROTOCOLS: &str = "WM_PROTOCOLS";
const WM_DELETE_WINDOW: &str = "WM_DELETE_WINDOW";
const NET_WM_NAME: &str = "_NET_WM_NAME";
const MAX_PROTOCOLS: u32 = 32;
const MAX_TITLE_WORDS: u32 = 1024;
const BOUND_KEYCODES: &str = "_MANGO_BOUND_KEYCODES";
const MAX_KEYCODES: u32 = 256;
const CLIENTS_RELOAD_KEYMAP: Duration = Duration::from_millis(250);
const MM_PER_INCH: f64 = 25.4;
const DOTS_PER_INCH: f64 = 96.0;

pub struct Screen {
    conn: RustConnection,
    root: Window,
    width: Cell<u16>,
    height: Cell<u16>,
    bound_atom: Atom,
    keymap: RefCell<Keymap>,
}

struct Keymap {
    min_keycode: u8,
    per_keycode: u8,
    keysyms: Vec<u32>,
    bound: VecDeque<u8>,
}

#[derive(Clone, Copy)]
pub struct KeyStroke {
    pub keycode: u8,
    pub shifted: bool,
}

impl Screen {
    pub fn connect(number: u32, cookie: &[u8]) -> Result<Self, DisplayError> {
        let socket = format!("/tmp/.X11-unix/X{number}");
        let stream = SocketAddr::from_abstract_name(&socket)
            .and_then(|address| UnixStream::connect_addr(&address))
            .map_err(|error| x11(format!("abstract socket @{socket}: {error}")))?;
        let (stream, _) = DefaultStream::from_unix_stream(stream).map_err(x11)?;
        let conn = RustConnection::connect_to_stream_with_auth_info(
            stream,
            0,
            AUTH_PROTOCOL.to_vec(),
            cookie.to_vec(),
        )
        .map_err(x11)?;
        let setup = conn.setup();
        let screen = &setup.roots[0];
        let (root, width, height) = (screen.root, screen.width_in_pixels, screen.height_in_pixels);
        let (min_keycode, max_keycode) = (setup.min_keycode, setup.max_keycode);
        let mapping = conn
            .get_keyboard_mapping(min_keycode, max_keycode - min_keycode + 1)
            .map_err(x11)?
            .reply()
            .map_err(x11)?;
        let bound_atom = conn
            .intern_atom(false, BOUND_KEYCODES.as_bytes())
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .atom;
        let bound = conn
            .get_property(false, root, bound_atom, AtomEnum::CARDINAL, 0, MAX_KEYCODES)
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .value
            .into_iter()
            .filter(|keycode| (min_keycode..=max_keycode).contains(keycode))
            .collect();
        Ok(Self {
            conn,
            root,
            width: Cell::new(width),
            height: Cell::new(height),
            bound_atom,
            keymap: RefCell::new(Keymap {
                min_keycode,
                per_keycode: mapping.keysyms_per_keycode,
                keysyms: mapping.keysyms,
                bound,
            }),
        })
    }

    pub fn width(&self) -> u16 {
        self.width.get()
    }

    pub fn height(&self) -> u16 {
        self.height.get()
    }

    pub fn resize(&self, width: u16, height: u16) -> Result<(), DisplayError> {
        let old = (self.width(), self.height());
        self.conn
            .set_close_down_mode(CloseDown::RETAIN_PERMANENT)
            .map_err(x11)?;
        let resources = self
            .conn
            .randr_get_screen_resources(self.root)
            .map_err(x11)?
            .reply()
            .map_err(x11)?;
        let (Some(&crtc), Some(&output)) = (resources.crtcs.first(), resources.outputs.first())
        else {
            return Err(x11("the display has no RandR output"));
        };
        let previous = self
            .conn
            .randr_get_crtc_info(crtc, resources.config_timestamp)
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .mode;
        let mode = match resources
            .modes
            .iter()
            .find(|mode| (mode.width, mode.height) == (width, height))
        {
            Some(mode) => mode.id,
            None => self.create_mode(output, width, height)?,
        };
        self.set_screen_size(old.0.max(width), old.1.max(height))?;
        self.conn
            .randr_set_crtc_config(
                crtc,
                x11rb::CURRENT_TIME,
                resources.config_timestamp,
                0,
                0,
                mode,
                Rotation::ROTATE0,
                &[output],
            )
            .map_err(x11)?
            .reply()
            .map_err(x11)?;
        self.set_screen_size(width, height)?;
        let is_kept = resources
            .modes
            .iter()
            .any(|known| known.id == previous && (known.width, known.height) == MAX_SIZE);
        if previous != mode && !is_kept {
            self.conn
                .randr_delete_output_mode(output, previous)
                .map_err(x11)?
                .check()
                .map_err(x11)?;
            self.conn
                .randr_destroy_mode(previous)
                .map_err(x11)?
                .check()
                .map_err(x11)?;
        }
        self.width.set(width);
        self.height.set(height);
        self.fit_full_screen_windows(old, (width, height))?;
        self.sync()
    }

    fn create_mode(&self, output: u32, width: u16, height: u16) -> Result<Mode, DisplayError> {
        let name = format!("{width}x{height}");
        let info = ModeInfo {
            width,
            height,
            hsync_start: width,
            hsync_end: width,
            htotal: width,
            vsync_start: height,
            vsync_end: height,
            vtotal: height,
            name_len: u16::try_from(name.len()).map_err(x11)?,
            ..ModeInfo::default()
        };
        let mode = self
            .conn
            .randr_create_mode(self.root, info, name.as_bytes())
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .mode;
        self.conn
            .randr_add_output_mode(output, mode)
            .map_err(x11)?
            .check()
            .map_err(x11)?;
        Ok(mode)
    }

    fn set_screen_size(&self, width: u16, height: u16) -> Result<(), DisplayError> {
        let millimetres = |pixels: u16| (f64::from(pixels) * MM_PER_INCH / DOTS_PER_INCH) as u32;
        self.conn
            .randr_set_screen_size(
                self.root,
                width,
                height,
                millimetres(width),
                millimetres(height),
            )
            .map_err(x11)?
            .check()
            .map_err(x11)
    }

    fn fit_full_screen_windows(
        &self,
        old: (u16, u16),
        new: (u16, u16),
    ) -> Result<(), DisplayError> {
        let fills = |size: u16, root: u16| size == root || size + 1 == root;
        for window in self.top_level_windows()? {
            let Some(attributes) = unless_gone(
                self.conn
                    .get_window_attributes(window)
                    .map_err(x11)?
                    .reply(),
            )?
            else {
                continue;
            };
            if attributes.map_state != MapState::VIEWABLE || attributes.override_redirect {
                continue;
            }
            let Some(geometry) = unless_gone(self.conn.get_geometry(window).map_err(x11)?.reply())?
            else {
                continue;
            };
            let is_full_screen = (geometry.x, geometry.y) == (0, 0)
                && fills(geometry.width, old.0)
                && fills(geometry.height, old.1);
            if is_full_screen {
                let size = ConfigureWindowAux::new()
                    .width(u32::from(new.0))
                    .height(u32::from(new.1));
                unless_gone(
                    self.conn
                        .configure_window(window, &size)
                        .map_err(x11)?
                        .check(),
                )?;
            }
        }
        Ok(())
    }

    pub fn has_xtest(&self) -> Result<bool, DisplayError> {
        Ok(self
            .conn
            .extension_information(XTEST)
            .map_err(x11)?
            .is_some())
    }

    pub fn screenshot(&self) -> Result<Vec<u8>, DisplayError> {
        let image = self
            .conn
            .get_image(
                ImageFormat::Z_PIXMAP,
                self.root,
                0,
                0,
                self.width(),
                self.height(),
                u32::MAX,
            )
            .map_err(x11)?
            .reply()
            .map_err(x11)?;
        let setup = self.conn.setup();
        let bits_per_pixel = setup
            .pixmap_formats
            .iter()
            .find(|format| format.depth == image.depth)
            .map(|format| format.bits_per_pixel);
        if bits_per_pixel != Some(32) || setup.image_byte_order != ImageOrder::LSB_FIRST {
            return Err(x11(format!(
                "unsupported pixel format: depth {} with {bits_per_pixel:?} bits per pixel",
                image.depth
            )));
        }
        let rgb: Vec<u8> = image
            .data
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|[blue, green, red, _]| [*red, *green, *blue])
            .collect();
        encode_png(&rgb, self.width(), self.height())
    }

    pub fn pointer(&self) -> Result<Point, DisplayError> {
        let pointer = self
            .conn
            .query_pointer(self.root)
            .map_err(x11)?
            .reply()
            .map_err(x11)?;
        Ok(Point {
            x: u16::try_from(pointer.root_x).map_err(x11)?,
            y: u16::try_from(pointer.root_y).map_err(x11)?,
        })
    }

    pub fn move_to(&self, point: Point) -> Result<(), DisplayError> {
        let x = i16::try_from(point.x).map_err(x11)?;
        let y = i16::try_from(point.y).map_err(x11)?;
        self.fake(x11rb::protocol::xproto::MOTION_NOTIFY_EVENT, 0, x, y)
    }

    pub fn button(&self, button: u8, pressed: bool) -> Result<(), DisplayError> {
        let kind = if pressed {
            x11rb::protocol::xproto::BUTTON_PRESS_EVENT
        } else {
            x11rb::protocol::xproto::BUTTON_RELEASE_EVENT
        };
        self.fake(kind, button, 0, 0)
    }

    pub fn key(&self, keycode: u8, pressed: bool) -> Result<(), DisplayError> {
        let kind = if pressed {
            x11rb::protocol::xproto::KEY_PRESS_EVENT
        } else {
            x11rb::protocol::xproto::KEY_RELEASE_EVENT
        };
        self.fake(kind, keycode, 0, 0)
    }

    fn fake(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<(), DisplayError> {
        self.conn
            .xtest_fake_input(kind, detail, x11rb::CURRENT_TIME, self.root, x, y, 0)
            .map_err(x11)?;
        self.sync()
    }

    pub fn sync(&self) -> Result<(), DisplayError> {
        self.conn
            .get_input_focus()
            .map_err(x11)?
            .reply()
            .map_err(x11)?;
        Ok(())
    }

    pub fn stroke(&self, keysym: Keysym) -> Option<KeyStroke> {
        let keymap = self.keymap.borrow();
        let per = usize::from(keymap.per_keycode);
        keymap
            .keysyms
            .chunks_exact(per)
            .enumerate()
            .find_map(|(index, columns)| {
                let column = columns
                    .iter()
                    .take(2)
                    .position(|sym| *sym == keysym.raw())?;
                Some(KeyStroke {
                    keycode: keymap.min_keycode + u8::try_from(index).ok()?,
                    shifted: column == 1,
                })
            })
    }

    pub fn is_shift_sensitive(&self, keycode: u8) -> bool {
        let keymap = self.keymap.borrow();
        let per = usize::from(keymap.per_keycode);
        let Some(index) = keycode.checked_sub(keymap.min_keycode) else {
            return false;
        };
        let start = usize::from(index) * per;
        match keymap.keysyms.get(start..start + per.min(2)) {
            Some([unshifted, shifted]) => *shifted != NO_SYMBOL && shifted != unshifted,
            _ => false,
        }
    }

    pub fn stroke_or_bind(&self, keysym: Keysym) -> Result<Option<KeyStroke>, DisplayError> {
        if let Some(stroke) = self.stroke(keysym) {
            return Ok(Some(stroke));
        }
        let Some(keycode) = self.free_keycode() else {
            return Ok(None);
        };
        let per = self.keymap.borrow().per_keycode;
        let columns = vec![keysym.raw(); usize::from(per)];
        self.conn
            .change_keyboard_mapping(1, keycode, per, &columns)
            .map_err(x11)?;
        let mut keymap = self.keymap.borrow_mut();
        let start = usize::from(keycode - keymap.min_keycode) * usize::from(per);
        keymap.keysyms[start..start + columns.len()].copy_from_slice(&columns);
        keymap.bound.push_back(keycode);
        self.conn
            .change_property8(
                PropMode::REPLACE,
                self.root,
                self.bound_atom,
                AtomEnum::CARDINAL,
                keymap.bound.make_contiguous(),
            )
            .map_err(x11)?;
        drop(keymap);
        self.sync()?;
        std::thread::sleep(CLIENTS_RELOAD_KEYMAP);
        Ok(Some(KeyStroke {
            keycode,
            shifted: false,
        }))
    }

    fn free_keycode(&self) -> Option<u8> {
        let mut keymap = self.keymap.borrow_mut();
        let spare = keymap
            .keysyms
            .chunks_exact(usize::from(keymap.per_keycode))
            .rposition(|columns| columns.iter().all(|sym| *sym == NO_SYMBOL))
            .and_then(|index| u8::try_from(index).ok())
            .map(|index| keymap.min_keycode + index);
        spare.or_else(|| keymap.bound.pop_front())
    }

    pub fn chrome_windows(&self) -> Result<usize, DisplayError> {
        self.chrome_window_ids().map(|windows| windows.len())
    }

    pub fn chrome_window_ids(&self) -> Result<Vec<Window>, DisplayError> {
        let mut windows = Vec::new();
        for window in self.top_level_windows()? {
            if self.is_visible_chrome(window)? {
                windows.push(window);
            }
        }
        Ok(windows)
    }

    pub fn is_chrome_window(&self, window: Window) -> Result<bool, DisplayError> {
        self.is_visible_chrome(window)
    }

    pub fn focused_chrome_window(&self) -> Result<Option<Window>, DisplayError> {
        let focus = self
            .conn
            .get_input_focus()
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .focus;
        if self.is_visible_chrome(focus)? {
            return Ok(Some(focus));
        }
        Ok(self.chrome_window_ids()?.into_iter().last())
    }

    pub fn focus_window(&self, window: Window) -> Result<(), DisplayError> {
        let config = ConfigureWindowAux::new()
            .x(0)
            .y(0)
            .width(u32::from(self.width()))
            .height(u32::from(self.height()))
            .stack_mode(StackMode::ABOVE);
        unless_gone(
            self.conn
                .configure_window(window, &config)
                .map_err(x11)?
                .check(),
        )?;
        unless_gone(
            self.conn
                .set_input_focus(InputFocus::POINTER_ROOT, window, x11rb::CURRENT_TIME)
                .map_err(x11)?
                .check(),
        )?;
        self.sync()
    }

    pub fn window_title(&self, window: Window) -> Result<Option<String>, DisplayError> {
        let net_wm_name = self.atom(NET_WM_NAME)?;
        let Some(reply) = unless_gone(
            self.conn
                .get_property(
                    false,
                    window,
                    net_wm_name,
                    AtomEnum::ANY,
                    0,
                    MAX_TITLE_WORDS,
                )
                .map_err(x11)?
                .reply(),
        )?
        else {
            return Ok(None);
        };
        if !reply.value.is_empty() {
            return Ok(Some(String::from_utf8_lossy(&reply.value).into_owned()));
        }
        let Some(fallback) = unless_gone(
            self.conn
                .get_property(
                    false,
                    window,
                    AtomEnum::WM_NAME,
                    AtomEnum::ANY,
                    0,
                    MAX_TITLE_WORDS,
                )
                .map_err(x11)?
                .reply(),
        )?
        else {
            return Ok(None);
        };
        Ok(Some(String::from_utf8_lossy(&fallback.value).into_owned()))
    }

    pub fn watch_titles(
        &self,
        mut on_change: impl FnMut(Window, Option<String>) -> bool,
    ) -> Result<(), DisplayError> {
        self.watch_top_level_windows()?;
        let net_wm_name = self.atom(NET_WM_NAME)?;
        let wm_name: Atom = AtomEnum::WM_NAME.into();
        for window in self.chrome_window_ids()? {
            self.watch_window_properties(window)?;
            if !on_change(window, self.window_title(window)?) {
                return Ok(());
            }
        }
        loop {
            match self.conn.wait_for_event().map_err(x11)? {
                Event::MapNotify(event) if event.event == self.root => {
                    if self.is_visible_chrome(event.window)? {
                        self.watch_window_properties(event.window)?;
                        if !on_change(event.window, self.window_title(event.window)?) {
                            return Ok(());
                        }
                    }
                }
                Event::PropertyNotify(event)
                    if event.atom == net_wm_name || event.atom == wm_name =>
                {
                    if self.is_visible_chrome(event.window)?
                        && !on_change(event.window, self.window_title(event.window)?)
                    {
                        return Ok(());
                    }
                }
                Event::DestroyNotify(event) if event.event == self.root => {
                    if !on_change(event.window, None) {
                        return Ok(());
                    }
                }
                Event::UnmapNotify(event) if event.event == self.root => {
                    if !on_change(event.window, None) {
                        return Ok(());
                    }
                }
                _ => {}
            }
        }
    }

    fn watch_window_properties(&self, window: Window) -> Result<(), DisplayError> {
        unless_gone(
            self.conn
                .change_window_attributes(
                    window,
                    &ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE),
                )
                .map_err(x11)?
                .check(),
        )?;
        self.sync()
    }

    pub fn is_chrome_focused(&self) -> Result<bool, DisplayError> {
        let focus = self
            .conn
            .get_input_focus()
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .focus;
        self.is_visible_chrome(focus)
    }

    pub fn watch_top_level_windows(&self) -> Result<(), DisplayError> {
        self.conn
            .change_window_attributes(
                self.root,
                &ChangeWindowAttributesAux::new().event_mask(EventMask::SUBSTRUCTURE_NOTIFY),
            )
            .map_err(x11)?;
        self.sync()
    }

    pub fn wait_for_last_chrome_window_to_close(&self) -> Result<(), DisplayError> {
        loop {
            let is_top_level_gone = match self.conn.wait_for_event().map_err(x11)? {
                Event::UnmapNotify(event) => event.event == self.root,
                Event::DestroyNotify(event) => event.event == self.root,
                _ => false,
            };
            if is_top_level_gone && self.chrome_windows()? == 0 {
                return Ok(());
            }
        }
    }

    pub fn close_window(&self, window: Window) -> Result<(), DisplayError> {
        let protocols = self.atom(WM_PROTOCOLS)?;
        let delete = self.atom(WM_DELETE_WINDOW)?;
        self.send_delete_window(window, protocols, delete)?;
        self.sync()
    }

    pub fn ask_windows_to_close(&self) -> Result<(), DisplayError> {
        let protocols = self.atom(WM_PROTOCOLS)?;
        let delete = self.atom(WM_DELETE_WINDOW)?;
        for window in self.top_level_windows()? {
            self.send_delete_window(window, protocols, delete)?;
        }
        self.sync()
    }

    fn send_delete_window(
        &self,
        window: Window,
        protocols: Atom,
        delete: Atom,
    ) -> Result<(), DisplayError> {
        let Some(supported) = unless_gone(
            self.conn
                .get_property(false, window, protocols, AtomEnum::ATOM, 0, MAX_PROTOCOLS)
                .map_err(x11)?
                .reply(),
        )?
        else {
            return Ok(());
        };
        if !supported
            .value32()
            .is_some_and(|mut atoms| atoms.any(|atom| atom == delete))
        {
            return Ok(());
        }
        let request = ClientMessageEvent::new(
            32,
            window,
            protocols,
            [delete, x11rb::CURRENT_TIME, 0, 0, 0],
        );
        unless_gone(
            self.conn
                .send_event(false, window, EventMask::NO_EVENT, request)
                .map_err(x11)?
                .check(),
        )?;
        Ok(())
    }

    fn top_level_windows(&self) -> Result<Vec<Window>, DisplayError> {
        Ok(self
            .conn
            .query_tree(self.root)
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .children)
    }

    fn atom(&self, name: &str) -> Result<Atom, DisplayError> {
        Ok(self
            .conn
            .intern_atom(false, name.as_bytes())
            .map_err(x11)?
            .reply()
            .map_err(x11)?
            .atom)
    }

    fn is_visible_chrome(&self, window: Window) -> Result<bool, DisplayError> {
        let Some(attributes) = unless_gone(
            self.conn
                .get_window_attributes(window)
                .map_err(x11)?
                .reply(),
        )?
        else {
            return Ok(false);
        };
        if attributes.map_state != MapState::VIEWABLE {
            return Ok(false);
        }
        let Some(class) = unless_gone(
            self.conn
                .get_property(false, window, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 64)
                .map_err(x11)?
                .reply(),
        )?
        else {
            return Ok(false);
        };
        Ok(String::from_utf8_lossy(&class.value)
            .to_lowercase()
            .contains("google-chrome"))
    }
}

fn unless_gone<T>(reply: Result<T, ReplyError>) -> Result<Option<T>, DisplayError> {
    match reply {
        Ok(value) => Ok(Some(value)),
        Err(ReplyError::X11Error(error)) if error.error_kind == ErrorKind::Window => Ok(None),
        Err(error) => Err(x11(error)),
    }
}

pub type SharedScreen = Arc<Mutex<Screen>>;

pub async fn on_screen<T: Send + 'static>(
    screen: &SharedScreen,
    run: impl FnOnce(&Screen) -> Result<T, DisplayError> + Send + 'static,
) -> Result<T, DisplayError> {
    let screen = screen.clone();
    tokio::task::spawn_blocking(move || {
        let screen = screen
            .lock()
            .map_err(|_| DisplayError::Failed("display connection lock poisoned".to_owned()))?;
        run(&screen)
    })
    .await
    .map_err(|error| DisplayError::Failed(format!("display task failed: {error}")))?
}

fn encode_png(rgb: &[u8], width: u16, height: u16) -> Result<Vec<u8>, DisplayError> {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, u32::from(width), u32::from(height));
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(png_failed)?;
    writer.write_image_data(rgb).map_err(png_failed)?;
    writer.finish().map_err(png_failed)?;
    Ok(png)
}

fn png_failed(error: png::EncodingError) -> DisplayError {
    DisplayError::Failed(format!("png encoding failed: {error}"))
}

fn x11(error: impl Display) -> DisplayError {
    DisplayError::Failed(format!("X11: {error}"))
}
