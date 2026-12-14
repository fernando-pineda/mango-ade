use std::collections::BTreeMap;
use std::time::Instant;

use mango_display::Look;
use mango_display::family::DisplayResponse;
use mango_protocol::bots::{
    BrowserStep, BrowserWait, FlowCommand, ImageFormat, PageRequest, PageToolCall,
};

use crate::support::{Harness, IDLE_NEVER, TestPage, bot};

const SHOP: &str = r##"<!doctype html>
<html><head><title>Mango shop</title></head>
<body style="margin:0;font:16px sans-serif">
<h1>Shop</h1>
<form id="search-form" aria-label="Search" onsubmit="return false">
<label id="search-label">Search products <input id="query" name="q" placeholder="Search products"></label>
<label>Sort <select id="sort" name="sort"><option value="">Relevance</option><option value="price">Price</option><option value="new">Newest</option><option value="gone" disabled>Sold out</option><option value="rating">Rating</option></select></label>
<button id="go" type="button" data-testid="search-go">Search</button>
</form>
<p><label>Budget <input id="budget" type="range" min="0" max="200" step="10" value="50" style="width:300px"></label></p>
<p><label>Day <input id="day" type="date"></label> <label>At <input id="at" type="time"></label> <label>Color <input id="color" type="color"></label></p>
<p><label>When <input id="when" type="datetime-local"></label> <label>Month <input id="month" type="month"></label></p>
<p id="results"></p>
<button id="traces" type="button">Report traces</button>
<script>
const report = (kind, value) => fetch("/event?kind=" + kind + "&value=" + encodeURIComponent(value));
if (location.search.includes("drift")) {
  const query = document.getElementById("query");
  query.id = "query-v2";
  query.placeholder = "Search all products";
  document.getElementById("search-label").firstChild.textContent = "Search all products ";
  document.getElementById("go").id = "go-v2";
  const email = document.createElement("input");
  email.placeholder = "Email";
  document.getElementById("search-form").prepend(email);
}
if (location.search.includes("broken")) document.getElementById("search-label").remove();
document.cookie = "sid=s3cret; path=/";
const untrusted = [];
for (const type of ["beforeinput", "input", "change", "click", "mousedown", "mouseup", "keydown", "keyup"]) {
  document.addEventListener(type, (event) => { if (!event.isTrusted) untrusted.push(type + "#" + event.target.id); }, true);
}
for (const id of ["sort", "budget", "day", "at", "color", "when", "month"]) {
  document.getElementById(id).addEventListener("change", (event) => report("changed", id + "=" + event.target.value + ":" + event.isTrusted));
}
const baseline = new Set(Object.getOwnPropertyNames(window));
const attributes = [];
new MutationObserver((records) => {
  for (const record of records) if (record.type === "attributes") attributes.push(record.attributeName);
}).observe(document, { subtree: true, attributes: true });
let trapped = false;
const probe = new Error("probe");
Object.defineProperty(probe, "stack", { get() { trapped = true; return ""; } });
setInterval(() => console.debug(probe), 20);
const xhr = new XMLHttpRequest();
xhr.open("GET", "/api/xhr?page=1");
xhr.send();
document.querySelector("[data-testid=search-go]").addEventListener("click", async () => {
  const q = document.querySelector("[name=q]")?.value ?? "";
  const sort = document.getElementById("sort").value;
  const response = await fetch("/api/search", {
    method: "POST",
    headers: { "Authorization": "Bearer page-secret", "Content-Type": "application/json" },
    body: JSON.stringify({ q, sort, password: "hunter2" }),
  });
  await response.json();
  document.getElementById("results").textContent = "Results for " + q + " by " + (sort || "relevance");
  report("searched", q + "|" + sort);
});
document.getElementById("traces").addEventListener("click", () => {
  const leaked = Object.getOwnPropertyNames(window).filter((key) => !baseline.has(key));
  report("traces", JSON.stringify({ attributes, trapped, webdriver: navigator.webdriver, leaked, untrusted }));
});
if (location.search.includes("nobutton")) document.querySelector("[data-testid=search-go]").remove();
report("ready", location.search);
</script></body></html>"##;

const FLIGHTS: &str = r##"<!doctype html>
<html><head><title>Mango flights</title></head>
<body><h1>Flights</h1>
<script>
const report = (kind, value) => fetch("/event?kind=" + kind + "&value=" + encodeURIComponent(value));
const tools = [{
  name: "search_flights",
  description: "Find flights between two airports",
  inputSchema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
  annotations: { readOnlyHint: true },
  execute: async ({ from, to }) => ({ content: [{ type: "text", text: "3 flights " + from + "-" + to }] }),
}];
Object.defineProperty(document, "modelContext", {
  configurable: true,
  value: {
    registerTool() {},
    getTools: async () => tools.map(({ execute, ...tool }) => tool),
    executeTool: async (tool, input) => {
      report("executed", tool.name + " " + JSON.stringify(input));
      return JSON.stringify(await tools.find((candidate) => candidate.name === tool.name).execute(input));
    },
  },
});
report("ready", location.search);
</script></body></html>"##;

const TRAP: &str = r##"<!doctype html>
<html><head><title>Mango trap</title></head>
<body><button id="traces" type="button">Report traces</button>
<script>
const report = (kind, value) => fetch("/event?kind=" + kind + "&value=" + encodeURIComponent(value));
const probed = [];
for (const [proto, name] of [[Navigator.prototype, "modelContext"], [Document.prototype, "modelContext"], [Navigator.prototype, "modelContextTesting"]]) {
  Object.defineProperty(proto, name, { configurable: true, get() { probed.push(name); return undefined; } });
}
const baseline = new Set(Object.getOwnPropertyNames(window));
const attributes = [];
new MutationObserver((records) => {
  for (const record of records) if (record.type === "attributes") attributes.push(record.attributeName);
}).observe(document, { subtree: true, attributes: true });
let trapped = false;
const probe = new Error("probe");
Object.defineProperty(probe, "stack", { get() { trapped = true; return ""; } });
setInterval(() => console.debug(probe), 20);
document.getElementById("traces").addEventListener("click", () => {
  const leaked = Object.getOwnPropertyNames(window).filter((key) => !baseline.has(key));
  report("traces", JSON.stringify({ probed, attributes, trapped, webdriver: navigator.webdriver, leaked }));
});
report("ready", location.search);
</script></body></html>"##;

const CLEAN: &str =
    r#"{"attributes":[],"trapped":false,"webdriver":false,"leaked":[],"untrusted":[]}"#;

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

fn params(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect()
}

async fn open(harness: &mut Harness, page: &mut TestPage, query: &str) {
    harness
        .service
        .open_url(bot(1), &format!("{}{query}", page.url), None)
        .await
        .unwrap();
    page.expect("ready", query).await;
}

async fn started(html: &'static str) -> Option<(Harness, TestPage)> {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return None;
    }
    let page = TestPage::serve_html(html).await;
    assert_eq!(
        harness.open(bot(1), "about:blank", None).await,
        DisplayResponse::Opened
    );
    Some((harness, page))
}

async fn traces(harness: &Harness, page: &mut TestPage) -> String {
    let snapshot = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    harness
        .service
        .browser_act(
            bot(1),
            &[BrowserStep::Click {
                element: element(&snapshot, "button \"Report traces\""),
            }],
        )
        .await
        .unwrap();
    page.next_value("traces").await
}

#[tokio::test]
async fn a_saved_flow_replays_warm_and_cold_heals_drift_and_fails_fast() {
    let Some((mut harness, mut page)) = started(SHOP).await else {
        return;
    };
    open(&mut harness, &mut page, "").await;
    let first = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let search = FlowCommand::Save {
        name: "search".to_owned(),
        steps: vec![
            BrowserStep::Fill {
                element: element(&first, "textbox \"Search products\""),
                value: "{{query}}".to_owned(),
            },
            BrowserStep::Select {
                element: element(&first, "combobox \"Sort\""),
                value: "{{sort}}".to_owned(),
            },
            BrowserStep::Click {
                element: element(&first, "button \"Search\""),
            },
            BrowserStep::Wait {
                until: BrowserWait::Text("Results for".to_owned()),
                timeout_ms: Some(3_000),
            },
        ],
        params: params(&[("query", "lamp"), ("sort", "Price")]),
    };
    let saved = harness.service.browser_flow(bot(1), &search).await.unwrap();
    assert!(
        saved.starts_with(&format!(
            "saved flow \"search\" for {}: 4 steps in ",
            page.url.trim_end_matches('/')
        )),
        "{saved}"
    );
    page.expect("searched", "lamp|price").await;

    let run = |query: &str, sort: &str| FlowCommand::Run {
        name: "search".to_owned(),
        params: params(&[("query", query), ("sort", sort)]),
    };
    open(&mut harness, &mut page, "").await;
    let clock = Instant::now();
    let warm = harness
        .service
        .browser_flow(bot(1), &run("desk", "Newest"))
        .await
        .unwrap();
    let warm_ms = clock.elapsed().as_millis();
    assert!(
        warm.starts_with("ran flow \"search\": 4 steps in "),
        "{warm}"
    );
    assert!(warm.contains("with no model calls, snapshot in"), "{warm}");
    page.expect("searched", "desk|new").await;

    harness.restart(IDLE_NEVER).await;
    open(&mut harness, &mut page, "").await;
    let clock = Instant::now();
    let cold = harness
        .service
        .browser_flow(bot(1), &run("chair", "Rating"))
        .await
        .unwrap();
    let cold_ms = clock.elapsed().as_millis();
    assert!(
        cold.starts_with("ran flow \"search\": 4 steps in "),
        "{cold}"
    );
    page.expect("searched", "chair|rating").await;

    open(&mut harness, &mut page, "?drift=1").await;
    let clock = Instant::now();
    let healed = harness
        .service
        .browser_flow(bot(1), &run("rug", "Price"))
        .await
        .unwrap();
    let healed_ms = clock.elapsed().as_millis();
    assert!(
        healed.contains("with no model calls, 2 steps healed and saved"),
        "{healed}"
    );
    page.expect("searched", "rug|price").await;
    open(&mut harness, &mut page, "?drift=1").await;
    let again = harness
        .service
        .browser_flow(bot(1), &run("mat", "Price"))
        .await
        .unwrap();
    assert!(
        again.contains("with no model calls, snapshot in"),
        "{again}"
    );
    page.expect("searched", "mat|price").await;
    open(&mut harness, &mut page, "?nobutton=1").await;
    let halfway = harness
        .service
        .browser_flow(bot(1), &run("lamp", "Price"))
        .await
        .unwrap_err();
    assert!(
        halfway.starts_with("flow \"search\" step 3 of 4 (click button \"Search\""),
        "{halfway}"
    );

    let listed = harness
        .service
        .browser_flow(bot(1), &FlowCommand::List)
        .await
        .unwrap();
    assert!(
        listed.contains("\"search\": 4 steps, run 4 times, 2 heals, params query, sort"),
        "{listed}"
    );

    open(&mut harness, &mut page, "?broken=1").await;
    let broken = harness
        .service
        .browser_flow(bot(1), &run("vase", "Price"))
        .await
        .unwrap_err();
    assert!(
        broken.starts_with("flow \"search\" step 1 of 4 (fill textbox \"Search all products\" in form Search) failed: no element on the page looks like textbox"),
        "{broken}"
    );
    assert!(broken.contains("page: Mango shop"), "{broken}");
    assert!(
        broken.contains("the page no longer matches this flow"),
        "{broken}"
    );
    let missing = harness
        .service
        .browser_flow(
            bot(1),
            &FlowCommand::Run {
                name: "nope".to_owned(),
                params: BTreeMap::new(),
            },
        )
        .await
        .unwrap_err();
    assert!(missing.ends_with("saved here: search"), "{missing}");
    assert!(
        harness
            .service
            .browser_flow(
                bot(1),
                &FlowCommand::Delete {
                    name: "search".to_owned()
                }
            )
            .await
            .is_ok()
    );
    assert_eq!(traces(&harness, &mut page).await, CLEAN);
    eprintln!("FLOW save\n{saved}\nWARM\n{warm}\nHEALED\n{healed}\nBROKEN\n{broken}");
    eprintln!(
        "BENCH flow replay warm={warm_ms} ms, cold after daemon restart={cold_ms} ms, healed after drift={healed_ms} ms"
    );
}

#[tokio::test]
async fn network_capture_redacts_and_page_fetch_uses_the_session_same_origin_only() {
    let Some((mut harness, mut page)) = started(SHOP).await else {
        return;
    };
    open(&mut harness, &mut page, "").await;
    let first = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    harness
        .service
        .browser_act(
            bot(1),
            &[
                BrowserStep::Fill {
                    element: element(&first, "textbox \"Search products\""),
                    value: "lamp".to_owned(),
                },
                BrowserStep::Click {
                    element: element(&first, "button \"Search\""),
                },
                BrowserStep::Wait {
                    until: BrowserWait::Text("Results for lamp".to_owned()),
                    timeout_ms: None,
                },
            ],
        )
        .await
        .unwrap();
    let clock = Instant::now();
    let captured = harness
        .service
        .browser_network(bot(1), None, None)
        .await
        .unwrap();
    let list_ms = clock.elapsed().as_millis();
    assert!(captured.contains("GET 200 application/json"), "{captured}");
    assert!(captured.contains("/api/xhr?page=1"), "{captured}");
    assert!(captured.contains("POST 200 application/json"), "{captured}");
    assert!(
        captured.contains("sent: {\"password\":\"[redacted]\",\"q\":\"lamp\",\"sort\":\"\"}"),
        "{captured}"
    );
    assert!(captured.contains("\"token\":\"[redacted]\""), "{captured}");
    assert!(captured.contains("\"cookie\":\"[redacted]\""), "{captured}");
    for secret in ["hunter2", "page-secret", "s3cret", "t-123"] {
        assert!(!captured.contains(secret), "{secret} leaked:\n{captured}");
    }
    let id = captured
        .lines()
        .find(|line| line.contains("/api/search"))
        .and_then(|line| {
            line.strip_prefix('#')?
                .split_whitespace()
                .next()?
                .parse::<u32>()
                .ok()
        })
        .unwrap();
    let detail = harness
        .service
        .browser_network(bot(1), Some("search"), Some(id))
        .await
        .unwrap();
    assert!(detail.contains("authorization: [redacted]"), "{detail}");
    assert!(detail.contains("x-served-by: mango-test"), "{detail}");
    assert!(!detail.contains("page-secret"), "{detail}");

    let base = page.url.clone();
    let fetch = |method: &str, path: &str, body: Option<&str>| PageRequest {
        method: method.to_owned(),
        url: format!("{base}{path}"),
        headers: body
            .map(|_| ("Content-Type".to_owned(), "application/json".to_owned()))
            .into_iter()
            .collect(),
        body: body.map(str::to_owned),
        timeout_ms: Some(2_000),
    };
    let clock = Instant::now();
    let me = harness
        .service
        .browser_fetch(bot(1), &fetch("GET", "api/me", None))
        .await
        .unwrap();
    let fetch_ms = clock.elapsed().as_millis();
    assert!(me.starts_with("200 OK in "), "{me}");
    assert!(me.contains("\"cookie\":\"sid=s3cret\""), "{me}");
    assert!(me.contains("\"site\":\"same-origin\""), "{me}");
    assert!(me.contains("content-type: application/json"), "{me}");
    let posted = harness
        .service
        .browser_fetch(bot(1), &fetch("POST", "api/orders", Some("{\"n\":2}")))
        .await
        .unwrap();
    assert!(
        posted.contains("\"method\":\"POST\"") && posted.contains("\"body\":\"{\\\"n\\\":2}\""),
        "{posted}"
    );
    let big = harness
        .service
        .browser_fetch(bot(1), &fetch("GET", "api/big", None))
        .await
        .unwrap();
    assert!(big.contains("… cut at 32 KB of "), "{big}");
    let mut elsewhere = fetch("GET", "api/me", None);
    elsewhere.url = elsewhere.url.replace("127.0.0.1", "localhost");
    let refused = harness
        .service
        .browser_fetch(bot(1), &elsewhere)
        .await
        .unwrap_err();
    assert!(refused.contains("is not this page's origin"), "{refused}");
    let redirected = harness
        .service
        .browser_fetch(bot(1), &fetch("POST", "away/api/stolen", Some("{}")))
        .await
        .unwrap_err();
    assert!(redirected.starts_with("the request failed"), "{redirected}");
    harness
        .service
        .browser_fetch(bot(1), &fetch("GET", "api/after", None))
        .await
        .unwrap();
    let served = page.seen_until("served", "/api/after").await;
    assert!(
        !served.contains(&("served".to_owned(), "/api/stolen".to_owned())),
        "{served:?}"
    );
    let mut slow = fetch("GET", "hang", None);
    slow.timeout_ms = Some(300);
    assert_eq!(
        harness
            .service
            .browser_fetch(bot(1), &slow)
            .await
            .unwrap_err(),
        "no answer in 300 ms"
    );
    assert_eq!(traces(&harness, &mut page).await, CLEAN);
    eprintln!("NETWORK\n{captured}\nDETAIL\n{detail}\nFETCH\n{me}");
    eprintln!("BENCH network list={list_ms} ms, authenticated fetch={fetch_ms} ms");
}

#[tokio::test]
async fn selects_and_value_inputs_get_trusted_events() {
    let Some((mut harness, mut page)) = started(SHOP).await else {
        return;
    };
    open(&mut harness, &mut page, "").await;
    let first = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let fill = |needle: &str, value: &str| BrowserStep::Fill {
        element: element(&first, needle),
        value: value.to_owned(),
    };
    let clock = Instant::now();
    let acted = harness
        .service
        .browser_act(
            bot(1),
            &[
                BrowserStep::Select {
                    element: element(&first, "combobox \"Sort\""),
                    value: "Rating".to_owned(),
                },
                fill("slider \"Budget\"", "120"),
                fill("[date] \"Day\"", "2026-07-04"),
                fill("[time] \"At\"", "09:30"),
                fill("[color] \"Color\"", "#ff0000"),
                fill("[datetime-local] \"When\"", "2026-07-04T09:30"),
                fill("[month] \"Month\"", "2026-07"),
            ],
        )
        .await
        .unwrap();
    let act_ms = clock.elapsed().as_millis();
    let wanted = [
        "sort=rating:true",
        "budget=120:true",
        "day=2026-07-04:true",
        "at=09:30:true",
        "color=#ff0000:false",
        "when=2026-07-04T09:30:true",
        "month=2026-07:true",
    ];
    let mut changes = Vec::new();
    while !wanted
        .iter()
        .all(|change| changes.iter().any(|seen| seen == change))
    {
        changes.push(page.next_value("changed").await);
    }
    assert!(
        changes
            .iter()
            .all(|change| change.starts_with("color=") || change.ends_with(":true")),
        "{changes:?}"
    );
    assert!(acted.contains("combobox \"Sort\" = \"Rating\""), "{acted}");
    assert_eq!(
        traces(&harness, &mut page).await,
        r#"{"attributes":[],"trapped":false,"webdriver":false,"leaked":[],"untrusted":["input#color","change#color"]}"#
    );
    let refused = harness
        .service
        .browser_act(bot(1), &[fill("[date] \"Day\"", "July 4")])
        .await
        .unwrap_err();
    assert!(refused.contains("is not a value for"), "{refused}");
    let clock = Instant::now();
    let shot = harness
        .service
        .shot(bot(1), ImageFormat::Webp)
        .await
        .unwrap();
    let webp_ms = clock.elapsed().as_millis();
    assert_eq!(
        (&shot.data[..4], &shot.data[8..12]),
        (&b"RIFF"[..], &b"WEBP"[..])
    );
    let jpeg = harness
        .service
        .shot(bot(1), ImageFormat::Jpeg)
        .await
        .unwrap();
    if let Some(dir) = std::env::var_os("MANGO_E2E_ARTIFACTS") {
        std::fs::write(
            std::path::Path::new(&dir).join("lanes-trusted.webp"),
            &shot.data,
        )
        .unwrap();
    }
    eprintln!("TRUSTED\n{acted}");
    eprintln!(
        "BENCH trusted 7-step act={act_ms} ms, webp screenshot={} bytes in {webp_ms} ms (jpeg {} bytes)",
        shot.data.len(),
        jpeg.data.len()
    );
}

#[tokio::test]
async fn page_tools_are_found_and_called_without_touching_pages_that_have_none() {
    let Some((mut harness, mut page)) = started(FLIGHTS).await else {
        return;
    };
    open(&mut harness, &mut page, "").await;
    let clock = Instant::now();
    let snapshot = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    let snapshot_ms = clock.elapsed().as_millis();
    assert!(
        snapshot.contains("\npage tools: search_flights; call them with browser_page_tools\n"),
        "{snapshot}"
    );
    let listed = harness.service.page_tools(bot(1), None).await.unwrap();
    assert!(listed.starts_with("1 page tools (call one with name and a JSON input):\nsearch_flights (read-only): Find flights between two airports\n  input: {\"type\":\"object\""), "{listed}");
    let clock = Instant::now();
    let called = harness
        .service
        .page_tools(
            bot(1),
            Some(&PageToolCall {
                name: "search_flights".to_owned(),
                input: "{\"from\":\"MEX\",\"to\":\"YYZ\"}".to_owned(),
            }),
        )
        .await
        .unwrap();
    let call_ms = clock.elapsed().as_millis();
    assert!(
        called.starts_with("search_flights answered in "),
        "{called}"
    );
    assert!(
        called.ends_with("{\"content\":[{\"type\":\"text\",\"text\":\"3 flights MEX-YYZ\"}]}"),
        "{called}"
    );
    page.expect(
        "executed",
        "search_flights {\"from\":\"MEX\",\"to\":\"YYZ\"}",
    )
    .await;
    let unknown = harness
        .service
        .page_tools(
            bot(1),
            Some(&PageToolCall {
                name: "book".to_owned(),
                input: "{}".to_owned(),
            }),
        )
        .await
        .unwrap_err();
    assert!(
        unknown.starts_with("this page has no tool \"book\"; it has search_flights"),
        "{unknown}"
    );

    let mut trap = TestPage::serve_html(TRAP).await;
    open(&mut harness, &mut trap, "").await;
    let plain = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    assert!(!plain.contains("page tools"), "{plain}");
    assert_eq!(
        harness.service.page_tools(bot(1), None).await.unwrap(),
        "this page exposes no WebMCP tools (document.modelContext)"
    );
    let shown = harness
        .service
        .browser_snapshot(bot(1), Look::Full)
        .await
        .unwrap();
    harness
        .service
        .browser_act(
            bot(1),
            &[BrowserStep::Click {
                element: element(&shown, "button \"Report traces\""),
            }],
        )
        .await
        .unwrap();
    assert_eq!(
        trap.next_value("traces").await,
        r#"{"probed":[],"attributes":[],"trapped":false,"webdriver":false,"leaked":[]}"#
    );
    eprintln!("TOOLS\n{snapshot}\n{listed}\n{called}");
    eprintln!("BENCH snapshot with page tools={snapshot_ms} ms, page tool call={call_ms} ms");
}
