use std::time::{Duration, Instant};

use mango_display::Look;
use mango_display::family::DisplayResponse;
use mango_protocol::bots::{BrowserStep, BrowserWait, ImageFormat};

use crate::support::{Harness, IDLE_NEVER, TestPage, bot};

const FORM: &str = r##"<!doctype html>
<html><head><title>Mango form</title></head>
<body style="margin:0;font:16px sans-serif">
<h1>Sign up</h1>
<label>Email <input id="email" type="email" required></label>
<label>Full name <input id="full-name" placeholder="Your name"></label>
<label>Country <select id="country"><option value="">Pick one</option><option value="mx">Mexico</option><option value="ca">Canada</option></select></label>
<label><input id="terms" type="checkbox"> I agree to the terms</label>
<button id="submit" type="button">Create account</button>
<div style="position:relative;display:inline-block"><button id="behind">Behind</button><div style="position:absolute;inset:0;background:#fff">Cover</div></div>
<a id="next" href="/?step=2">Next page</a>
<p id="status"></p>
<div style="height:3000px"></div><a href="/?step=2">Far link</a>
<script>
const report = (kind, value) => fetch(`/event?kind=${kind}&value=${encodeURIComponent(value)}`);
const untrusted = [];
for (const type of ["beforeinput", "input", "change", "click", "mousedown", "mouseup", "keydown", "keyup"]) {
  document.addEventListener(type, (event) => { if (!event.isTrusted) untrusted.push(type + "#" + event.target.id); }, true);
}
if (location.search.includes("step=")) document.getElementById("status").textContent = "Step " + location.search.split("=")[1];
if (location.search.includes("hang")) { const image = new Image(); image.src = "/hang"; document.body.append(image); }
const baseline = new Set(Object.getOwnPropertyNames(window));
const attributes = [];
new MutationObserver((records) => {
  for (const record of records) if (record.type === "attributes") attributes.push(record.attributeName);
}).observe(document, { subtree: true, attributes: true });
let trapped = false;
const probe = new Error("probe");
Object.defineProperty(probe, "stack", { get() { trapped = true; return ""; } });
setInterval(() => console.debug(probe), 20);
const state = { fullName: "", country: "" };
const fullName = document.getElementById("full-name");
fullName.addEventListener("input", () => { state.fullName = fullName.value; });
setInterval(() => { if (fullName.value !== state.fullName) fullName.value = state.fullName; }, 10);
const country = document.getElementById("country");
country.addEventListener("change", () => { state.country = country.value; });
document.getElementById("submit").addEventListener("click", (event) => {
  report("trusted", String(event.isTrusted));
  setTimeout(() => {
    const email = document.getElementById("email").value;
    const terms = document.getElementById("terms").checked;
    document.getElementById("status").textContent = "Saved " + email;
    const next = document.createElement("button");
    next.textContent = "Continue";
    document.body.insertBefore(next, document.getElementById("status"));
    report("saved", [email, state.fullName, state.country, terms].join("|"));
    const leaked = Object.getOwnPropertyNames(window).filter((key) => !baseline.has(key));
    report("traces", JSON.stringify({ attributes, trapped, webdriver: navigator.webdriver, leaked, untrusted }));
  }, 30);
});
report("ready", location.search);
</script></body></html>"##;

fn element(snapshot: &str, needle: &str) -> String {
    snapshot
        .lines()
        .find(|line| line.contains(needle))
        .and_then(|line| {
            line.trim_start_matches(['+', '~', '-', ' '])
                .split_whitespace()
                .next()
        })
        .unwrap_or_else(|| panic!("no {needle} in:\n{snapshot}"))
        .to_owned()
}

fn click(element: &str) -> BrowserStep {
    BrowserStep::Click {
        element: element.to_owned(),
    }
}

async fn save_shot(harness: &Harness, name: &str) -> (usize, Duration) {
    let started = Instant::now();
    let shot = harness
        .service
        .shot(bot(1), ImageFormat::Jpeg)
        .await
        .unwrap();
    let took = started.elapsed();
    assert_eq!(&shot.data[..3], &[0xFF, 0xD8, 0xFF]);
    assert_eq!(shot.scale, 1.0);
    if let Some(dir) = std::env::var_os("MANGO_E2E_ARTIFACTS") {
        std::fs::write(std::path::Path::new(&dir).join(name), &shot.data).unwrap();
    }
    (shot.data.len(), took)
}

async fn open_form(harness: &mut Harness, page: &mut TestPage) {
    assert_eq!(
        harness.open(bot(1), "about:blank", None).await,
        DisplayResponse::Opened
    );
    harness
        .service
        .open_url(bot(1), &page.url, None)
        .await
        .unwrap();
    page.expect("ready", "").await;
}

#[tokio::test]
async fn bot_browser_fills_a_form_in_one_batch_without_traces() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve_html(FORM).await;
    assert_eq!(
        harness.open(bot(1), "about:blank", None).await,
        DisplayResponse::Opened
    );

    let started = Instant::now();
    harness
        .service
        .open_url(bot(1), &page.url, None)
        .await
        .unwrap();
    let opened = started.elapsed();
    page.expect("ready", "").await;

    let started = Instant::now();
    let first = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let first_snapshot = started.elapsed();
    assert!(
        first.starts_with(&format!("page: Mango form | {}", page.url)),
        "{first}"
    );
    assert!(first.contains("heading 1 \"Sign up\""), "{first}");
    assert!(
        first.contains("1 element below (scroll down for more)"),
        "{first}"
    );

    let started = Instant::now();
    let unchanged = harness
        .service
        .browser_snapshot(bot(1), Look::Changes)
        .await
        .unwrap();
    let diff_snapshot = started.elapsed();
    assert_eq!(unchanged, "no changes in view");

    let steps = vec![
        BrowserStep::Fill {
            element: element(&first, "textbox \"Email\""),
            value: "a@b.c".to_owned(),
        },
        BrowserStep::Fill {
            element: element(&first, "textbox \"Full name\""),
            value: "Ada Lovelace".to_owned(),
        },
        BrowserStep::Select {
            element: element(&first, "combobox \"Country\""),
            value: "Canada".to_owned(),
        },
        click(&element(&first, "checkbox \"I agree to the terms\"")),
        click(&element(&first, "button \"Create account\"")),
        BrowserStep::Wait {
            until: BrowserWait::Text("Saved a@b.c".to_owned()),
            timeout_ms: Some(2_000),
        },
    ];
    let started = Instant::now();
    let acted = harness.service.browser_act(bot(1), &steps).await.unwrap();
    let act = started.elapsed();
    assert!(acted.starts_with("done: 6 steps in "), "{acted}");
    assert!(acted.contains("+ e"), "{acted}");
    assert!(acted.contains("button \"Continue\""), "{acted}");
    assert!(acted.contains("\"Email\" = \"a@b.c\""), "{acted}");
    assert!(
        acted.contains("\"I agree to the terms\" checked"),
        "{acted}"
    );
    assert!(!acted.contains("page: "), "{acted}");
    page.expect("trusted", "true").await;
    page.expect("saved", "a@b.c|Ada Lovelace|ca|true").await;
    page.expect(
        "traces",
        r#"{"attributes":[],"trapped":false,"webdriver":false,"leaked":[],"untrusted":["input#country","change#country"]}"#,
    )
    .await;

    let (jpeg_bytes, jpeg_took) = save_shot(&harness, "fast-browser-acted.jpg").await;
    let png = harness
        .service
        .shot(bot(1), ImageFormat::Png)
        .await
        .unwrap();
    assert_eq!(&png.data[..4], b"\x89PNG");

    harness.restart(IDLE_NEVER).await;
    let started = Instant::now();
    let reattached = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let cold_snapshot = started.elapsed();
    assert!(reattached.contains("button \"Continue\""), "{reattached}");

    eprintln!("SNAPSHOT\n{first}\nACTED\n{acted}");
    eprintln!(
        "BENCH browser_open={} ms, first snapshot={} ms, diff snapshot={} ms, 6-step act={} ms ({}), cold attach snapshot={} ms, jpeg screenshot={} bytes in {} ms (png {} bytes)",
        opened.as_millis(),
        first_snapshot.as_millis(),
        diff_snapshot.as_millis(),
        act.as_millis(),
        acted.lines().next().unwrap_or_default(),
        cold_snapshot.as_millis(),
        jpeg_bytes,
        jpeg_took.as_millis(),
        png.data.len()
    );
}

#[tokio::test]
async fn a_failing_step_stops_the_batch_and_returns_a_fresh_snapshot() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve_html(FORM).await;
    open_form(&mut harness, &mut page).await;
    let first = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let submit = element(&first, "button \"Create account\"");
    let behind = element(&first, "button \"Behind\"");

    let failed = harness
        .service
        .browser_act(bot(1), &[click(&submit), click(&behind), click(&submit)])
        .await
        .unwrap_err();
    assert!(
        failed.starts_with(&format!(
            "step 2 of 3 (click {behind}) failed: {behind} is covered by div \"Cover\""
        )),
        "{failed}"
    );
    assert!(failed.contains("page: Mango form"), "{failed}");
    page.expect("trusted", "true").await;

    let gone = harness
        .service
        .browser_act(bot(1), &[click("e999")])
        .await
        .unwrap_err();
    assert!(
        gone.starts_with("step 1 of 1 (click e999) failed: e999 is not on the page"),
        "{gone}"
    );
}

#[tokio::test]
async fn bot_browser_navigates_goes_back_and_manages_tabs() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve_html(FORM).await;
    open_form(&mut harness, &mut page).await;
    let second = format!("{}?step=2", page.url);

    let navigated = harness
        .service
        .browser_act(
            bot(1),
            &[
                BrowserStep::Navigate {
                    url: second.clone(),
                },
                BrowserStep::Back,
            ],
        )
        .await
        .unwrap();
    page.expect("ready", "?step=2").await;
    assert!(
        navigated.contains(&format!("page: Mango form | {}\n", page.url)),
        "{navigated}"
    );

    let opened = harness
        .service
        .browser_act(
            bot(1),
            &[BrowserStep::TabNew {
                url: Some(second.clone()),
            }],
        )
        .await
        .unwrap();
    assert!(
        opened.contains("tabs: [1] Mango form · [2*] Mango form"),
        "{opened}"
    );
    assert!(opened.contains(&second), "{opened}");

    let switched = harness
        .service
        .browser_act(bot(1), &[BrowserStep::TabSwitch { index: 1 }])
        .await
        .unwrap();
    assert!(
        switched.contains(&format!("page: Mango form | {}\n", page.url)),
        "{switched}"
    );

    let closed = harness
        .service
        .browser_act(bot(1), &[BrowserStep::TabClose { index: Some(2) }])
        .await
        .unwrap();
    assert!(!closed.contains("tabs:"), "{closed}");
    let last = harness
        .service
        .browser_act(bot(1), &[BrowserStep::TabClose { index: None }])
        .await
        .unwrap_err();
    assert!(
        last.starts_with("step 1 of 1 (tab_close) failed: cannot close the last tab"),
        "{last}"
    );
}

fn refs(snapshot: &str) -> Vec<u64> {
    snapshot
        .lines()
        .filter_map(|line| {
            line.trim_start_matches(['+', '~', '-', ' '])
                .split_whitespace()
                .next()?
                .strip_prefix('e')?
                .parse()
                .ok()
        })
        .collect()
}

#[tokio::test]
async fn a_click_that_navigates_is_followed_by_the_next_steps_on_the_new_page() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve_html(FORM).await;
    open_form(&mut harness, &mut page).await;
    let first = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();

    let acted = harness
        .service
        .browser_act(
            bot(1),
            &[
                click(&element(&first, "link \"Next page\"")),
                BrowserStep::Wait {
                    until: BrowserWait::Text("Step 2".to_owned()),
                    timeout_ms: None,
                },
                BrowserStep::Extract {
                    element: None,
                    selector: Some("#status".to_owned()),
                },
            ],
        )
        .await
        .unwrap();
    page.expect("ready", "?step=2").await;
    assert!(acted.contains("extract #status: Step 2"), "{acted}");
    assert!(
        acted.contains(&format!("page: Mango form | {}?step=2", page.url)),
        "{acted}"
    );
    let before = refs(&first).into_iter().max().unwrap();
    let after = refs(&acted);
    assert!(!after.is_empty(), "{acted}");
    assert!(
        after.iter().all(|reference| *reference > before),
        "{first}\n{acted}"
    );
}

#[tokio::test]
async fn a_page_still_loading_a_subresource_does_not_stall_later_steps() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let mut page = TestPage::serve_html(FORM).await;
    assert_eq!(
        harness.open(bot(1), "about:blank", None).await,
        DisplayResponse::Opened
    );
    harness
        .service
        .open_url(bot(1), &format!("{}?hang=1", page.url), None)
        .await
        .unwrap();
    page.expect("ready", "?hang=1").await;
    let first = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();

    let acted = harness
        .service
        .browser_act(
            bot(1),
            &[click(&element(&first, "button \"Create account\""))],
        )
        .await
        .unwrap();
    assert!(acted.starts_with("done: 1 steps in "), "{acted}");
    page.expect("trusted", "true").await;
}
