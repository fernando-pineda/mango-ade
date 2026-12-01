use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::Once;
use std::time::Duration;

use reqwest::header::{ACCEPT, CONTENT_TYPE, LOCATION};
use reqwest::{Client, Response, StatusCode, redirect};
use serde_json::{Value, json};
use url::{Host, Url};

use crate::address::resolve_public_web_address;

const MAX_RESULTS: u32 = 10;
pub(crate) const TAVILY_VAULT_KEY: &str = "tavily-api-key";
pub(crate) const BRAVE_VAULT_KEY: &str = "brave-api-key";
pub(crate) const EXA_VAULT_KEY: &str = "exa-api-key";

const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RESPONSE_BYTES: usize = 512 * 1024;
const MAX_TEXT_BYTES: usize = 16 * 1024;
const MAX_REDIRECTS: usize = 5;
const USER_AGENT: &str = "mango-bots/1.0";

const TAVILY_ENDPOINT: &str = "https://api.tavily.com/search";
const BRAVE_ENDPOINT: &str = "https://api.search.brave.com/res/v1/web/search";
const EXA_ENDPOINT: &str = "https://api.exa.ai/search";
const BING_RSS_ENDPOINT: &str = "https://www.bing.com/search";
const DDG_HTML_ENDPOINT: &str = "https://html.duckduckgo.com/html/";
const WIKIPEDIA_ENDPOINT: &str = "https://en.wikipedia.org/w/api.php";

static CRYPTO_PROVIDER: Once = Once::new();

#[derive(Debug, Default, Clone)]
pub(crate) struct SearchKeys {
    pub tavily: Option<String>,
    pub brave: Option<String>,
    pub exa: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

fn ensure_crypto_provider() {
    CRYPTO_PROVIDER.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn build_client() -> Result<Client, String> {
    ensure_crypto_provider();
    Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent(USER_AGENT)
        .build()
        .map_err(|error| format!("cannot start web client: {error}"))
}

fn build_pinned_client(url: &Url, addrs: &[SocketAddr]) -> Result<Client, String> {
    ensure_crypto_provider();
    let mut builder = Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent(USER_AGENT)
        .redirect(redirect::Policy::none());
    if let Some(Host::Domain(domain)) = url.host() {
        builder = builder.resolve_to_addrs(domain, addrs);
    }
    builder
        .build()
        .map_err(|error| format!("cannot start web client: {error}"))
}

pub(crate) async fn search(
    query: &str,
    max_results: u32,
    keys: &SearchKeys,
) -> Result<String, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("search query cannot be empty".to_owned());
    }
    let limit = max_results.clamp(1, MAX_RESULTS) as usize;
    let client = build_client()?;
    if let Some(key) = non_empty(&keys.tavily) {
        let results = search_tavily(&client, TAVILY_ENDPOINT, key, query, limit).await?;
        return Ok(format_results(query, &results, limit));
    }
    if let Some(key) = non_empty(&keys.brave) {
        let results = search_brave(&client, BRAVE_ENDPOINT, key, query, limit).await?;
        return Ok(format_results(query, &results, limit));
    }
    if let Some(key) = non_empty(&keys.exa) {
        let results = search_exa(&client, EXA_ENDPOINT, key, query, limit).await?;
        return Ok(format_results(query, &results, limit));
    }
    let results = search_open(
        &client,
        query,
        limit,
        BING_RSS_ENDPOINT,
        DDG_HTML_ENDPOINT,
        WIKIPEDIA_ENDPOINT,
    )
    .await?;
    Ok(format_results(query, &results, limit))
}

async fn search_open(
    client: &Client,
    query: &str,
    limit: usize,
    bing_endpoint: &str,
    ddg_endpoint: &str,
    wiki_endpoint: &str,
) -> Result<Vec<SearchResult>, String> {
    let mut errors = Vec::new();
    match search_bing_rss(client, bing_endpoint, query, limit).await {
        Ok(results) if !results.is_empty() => return Ok(results),
        Ok(_) => {}
        Err(error) => errors.push(format!("bing: {error}")),
    }
    match search_ddg_html(client, ddg_endpoint, query, limit).await {
        Ok(results) if !results.is_empty() => return Ok(results),
        Ok(_) => {}
        Err(error) => errors.push(format!("duckduckgo: {error}")),
    }
    match search_wikipedia(client, wiki_endpoint, query, limit).await {
        Ok(results) if !results.is_empty() => return Ok(results),
        Ok(_) => {}
        Err(error) => errors.push(format!("wikipedia: {error}")),
    }
    if errors.is_empty() {
        Ok(Vec::new())
    } else {
        Err(format!("web search failed ({})", errors.join("; ")))
    }
}

async fn search_tavily(
    client: &Client,
    endpoint: &str,
    api_key: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let response = client
        .post(endpoint)
        .json(&json!({
            "api_key": api_key,
            "query": query,
            "max_results": limit,
        }))
        .send()
        .await
        .map_err(|error| format!("search request failed: {error}"))?;
    let body = read_json(response).await?;
    let items = body["results"]
        .as_array()
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .filter_map(|item| {
            Some(SearchResult {
                title: item["title"].as_str()?.trim().to_owned(),
                url: item["url"].as_str()?.trim().to_owned(),
                snippet: clean_whitespace(item["content"].as_str().unwrap_or_default()),
            })
        })
        .collect();
    Ok(items)
}

async fn search_brave(
    client: &Client,
    endpoint: &str,
    api_key: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let mut url = Url::parse(endpoint).map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("count", &limit.to_string());
    let response = client
        .get(url)
        .header("X-Subscription-Token", api_key)
        .header(ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| format!("search request failed: {error}"))?;
    let body = read_json(response).await?;
    let items = body["web"]["results"]
        .as_array()
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .filter_map(|item| {
            Some(SearchResult {
                title: item["title"].as_str()?.trim().to_owned(),
                url: item["url"].as_str()?.trim().to_owned(),
                snippet: clean_whitespace(&strip_html(
                    item["description"].as_str().unwrap_or_default(),
                )),
            })
        })
        .collect();
    Ok(items)
}

async fn search_exa(
    client: &Client,
    endpoint: &str,
    api_key: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let response = client
        .post(endpoint)
        .header("x-api-key", api_key)
        .json(&json!({
            "query": query,
            "numResults": limit,
            "contents": { "text": { "maxCharacters": 400 } },
        }))
        .send()
        .await
        .map_err(|error| format!("search request failed: {error}"))?;
    let body = read_json(response).await?;
    let items = body["results"]
        .as_array()
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .filter_map(|item| {
            let url = item["url"].as_str()?.trim().to_owned();
            let title = item["title"]
                .as_str()
                .map(str::trim)
                .filter(|title| !title.is_empty())
                .unwrap_or(&url)
                .to_owned();
            Some(SearchResult {
                title,
                url,
                snippet: clean_whitespace(item["text"].as_str().unwrap_or_default()),
            })
        })
        .collect();
    Ok(items)
}

async fn search_bing_rss(
    client: &Client,
    endpoint: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let mut url = Url::parse(endpoint).map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("format", "rss")
        .append_pair("count", &limit.to_string());
    let response = client
        .get(url)
        .header(ACCEPT, "application/rss+xml, application/xml, text/xml")
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if response.status() != StatusCode::OK {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let bytes = read_bounded(response, MAX_RESPONSE_BYTES).await?;
    let xml = String::from_utf8_lossy(&bytes);
    Ok(parse_rss_items(&xml, limit))
}

async fn search_ddg_html(
    client: &Client,
    endpoint: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let mut url = Url::parse(endpoint).map_err(|error| error.to_string())?;
    url.query_pairs_mut().append_pair("q", query);
    let response = client
        .get(url)
        .header(ACCEPT, "text/html")
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if response.status() != StatusCode::OK {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let bytes = read_bounded(response, MAX_RESPONSE_BYTES).await?;
    let html = String::from_utf8_lossy(&bytes);
    Ok(parse_ddg_html(&html, limit))
}

async fn search_wikipedia(
    client: &Client,
    endpoint: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let mut url = Url::parse(endpoint).map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("action", "query")
        .append_pair("list", "search")
        .append_pair("srsearch", query)
        .append_pair("srlimit", &limit.to_string())
        .append_pair("format", "json");
    let response = client
        .get(url)
        .header(ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let body = read_json(response).await?;
    let items = body["query"]["search"]
        .as_array()
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .filter_map(|item| {
            let title = item["title"].as_str()?.trim().to_owned();
            let page_id = item["pageid"].as_u64()?;
            let snippet =
                clean_whitespace(&strip_html(item["snippet"].as_str().unwrap_or_default()));
            Some(SearchResult {
                title,
                url: format!("https://en.wikipedia.org/?curid={page_id}"),
                snippet,
            })
        })
        .collect();
    Ok(items)
}

pub(crate) async fn fetch(url: &str) -> Result<String, String> {
    fetch_with(url, |candidate| {
        Box::pin(resolve_public_web_address(candidate))
    })
    .await
}

type ResolveFuture<'a> = std::pin::Pin<
    Box<dyn std::future::Future<Output = Result<(Url, Vec<SocketAddr>), String>> + Send + 'a>,
>;

async fn fetch_with<F>(initial: &str, mut resolve: F) -> Result<String, String>
where
    F: FnMut(&str) -> ResolveFuture<'_>,
{
    let mut current = initial.trim().to_owned();
    for hop in 0..=MAX_REDIRECTS {
        let (url, addrs) = resolve(&current).await?;
        let client = build_pinned_client(&url, &addrs)?;
        let response = client
            .get(url.clone())
            .header(
                ACCEPT,
                "text/html, text/plain, application/json, application/xml;q=0.9, */*;q=0.1",
            )
            .send()
            .await
            .map_err(|error| format!("cannot fetch {url}: {error}"))?;
        let status = response.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err("too many redirects".to_owned());
            }
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| format!("redirect without Location header from {url}"))?;
            let next = url
                .join(location)
                .map_err(|error| format!("invalid redirect target {location:?}: {error}"))?;
            current = next.into();
            continue;
        }
        if !status.is_success() {
            return Err(format!("HTTP {} fetching {url}", status.as_u16()));
        }
        let content_type = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !is_textual(&content_type) {
            return Err(format!("cannot read non-text content ({content_type})"));
        }
        let bytes = read_bounded(response, MAX_RESPONSE_BYTES).await?;
        let raw = String::from_utf8_lossy(&bytes);
        return Ok(format_fetched(&url, &content_type, &raw));
    }
    Err("too many redirects".to_owned())
}

async fn read_json(response: Response) -> Result<Value, String> {
    let status = response.status();
    let bytes = read_bounded(response, MAX_RESPONSE_BYTES).await?;
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    serde_json::from_slice(&bytes).map_err(|error| format!("invalid JSON response: {error}"))
}

async fn read_bounded(mut response: Response, max_bytes: usize) -> Result<Vec<u8>, String> {
    let mut buffer = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("cannot read response body: {error}"))?
    {
        let remaining = max_bytes.saturating_sub(buffer.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        buffer.extend_from_slice(&chunk[..take]);
        if buffer.len() >= max_bytes {
            break;
        }
    }
    Ok(buffer)
}

fn non_empty(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn is_textual(content_type: &str) -> bool {
    let mime = content_type.split(';').next().unwrap_or_default().trim();
    mime.is_empty()
        || mime.starts_with("text/")
        || mime == "application/json"
        || mime == "application/xml"
        || mime == "application/xhtml+xml"
        || mime == "application/javascript"
        || mime.ends_with("+json")
        || mime.ends_with("+xml")
}

fn format_fetched(url: &Url, content_type: &str, raw: &str) -> String {
    let looks_html = content_type.contains("html")
        || raw.trim_start().starts_with("<!")
        || raw.trim_start().starts_with("<html")
        || raw.trim_start().starts_with("<HTML");
    let (title, body) = if looks_html {
        (extract_title(raw), extract_html_text(raw))
    } else {
        (None, normalize_lines(raw))
    };
    let body = truncate_utf8(&body, MAX_TEXT_BYTES);
    let mut output = String::new();
    if let Some(title) = title.filter(|title| !title.is_empty()) {
        output.push_str("Title: ");
        output.push_str(&title);
        output.push('\n');
    }
    output.push_str("URL: ");
    output.push_str(url.as_str());
    output.push_str("\n\n");
    if body.is_empty() {
        output.push_str("(no readable text)");
    } else {
        output.push_str(body);
    }
    output
}

fn format_results(query: &str, results: &[SearchResult], limit: usize) -> String {
    let mut seen = HashSet::new();
    let mut formatted = Vec::new();
    for item in results {
        let url = item.url.trim();
        if url.is_empty() || !seen.insert(url.to_owned()) {
            continue;
        }
        let title = if item.title.trim().is_empty() {
            url
        } else {
            item.title.trim()
        };
        let index = formatted.len() + 1;
        let mut entry = format!("{index}. {title}\n   {url}");
        let snippet = item.snippet.trim();
        if !snippet.is_empty() {
            entry.push_str("\n   ");
            entry.push_str(snippet);
        }
        formatted.push(entry);
        if formatted.len() >= limit {
            break;
        }
    }
    if formatted.is_empty() {
        return format!("No web results found for {query:?}.");
    }
    formatted.join("\n\n")
}

fn parse_rss_items(xml: &str, limit: usize) -> Vec<SearchResult> {
    let mut results = Vec::new();
    let mut rest = xml;
    while let Some(start) = find_ascii_ci(rest, "<item>") {
        let after_start = &rest[start + 6..];
        let Some(end) = find_ascii_ci(after_start, "</item>") else {
            break;
        };
        let block = &after_start[..end];
        rest = &after_start[end + 7..];
        let title = extract_xml_tag(block, "title").unwrap_or_default();
        let link = extract_xml_tag(block, "link").unwrap_or_default();
        let description = extract_xml_tag(block, "description").unwrap_or_default();
        if link.is_empty() {
            continue;
        }
        results.push(SearchResult {
            title: clean_whitespace(&decode_entities(&strip_html(&title))),
            url: decode_entities(&link).trim().to_owned(),
            snippet: clean_whitespace(&decode_entities(&strip_html(&description))),
        });
        if results.len() >= limit {
            break;
        }
    }
    results
}

fn extract_xml_tag(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let start = find_ascii_ci(block, &open)?;
    let after_open = &block[start + open.len()..];
    let gt = after_open.find('>')?;
    let content_start = &after_open[gt + 1..];
    let end = find_ascii_ci(content_start, &close)?;
    let raw = content_start[..end].trim();
    let inner = raw
        .strip_prefix("<![CDATA[")
        .and_then(|text| text.strip_suffix("]]>"))
        .unwrap_or(raw);
    Some(inner.to_owned())
}

fn parse_ddg_html(html: &str, limit: usize) -> Vec<SearchResult> {
    let mut results = Vec::new();
    let mut rest = html;
    while let Some(marker) = rest.find("result__a") {
        let before = &rest[..marker];
        let Some(anchor_start) = before.rfind("<a") else {
            rest = &rest[marker + 9..];
            continue;
        };
        let anchor_slice = &rest[anchor_start..];
        let Some(tag_end) = anchor_slice.find('>') else {
            break;
        };
        let open_tag = &anchor_slice[..tag_end];
        let after_tag = &anchor_slice[tag_end + 1..];
        let Some(close_a) = find_ascii_ci(after_tag, "</a>") else {
            break;
        };
        let title = clean_whitespace(&decode_entities(&strip_html(&after_tag[..close_a])));
        let href = extract_attr(open_tag, "href")
            .map(|raw| unwrap_ddg_redirect(&decode_entities(&raw)))
            .unwrap_or_default();
        let after_link = &after_tag[close_a + 4..];
        let next_result = after_link.find("result__a").unwrap_or(after_link.len());
        let chunk = &after_link[..next_result];
        let snippet = extract_class_text(chunk, "result__snippet").unwrap_or_default();
        rest = &after_link[next_result..];
        if href.is_empty() || !href.starts_with("http") {
            continue;
        }
        results.push(SearchResult {
            title,
            url: href,
            snippet,
        });
        if results.len() >= limit {
            break;
        }
    }
    results
}

fn extract_class_text(slice: &str, class_name: &str) -> Option<String> {
    let pos = slice.find(class_name)?;
    let after = &slice[pos..];
    let gt = after.find('>')?;
    let inner = &after[gt + 1..];
    let end = find_ascii_ci(inner, "</a>")
        .or_else(|| find_ascii_ci(inner, "</div>"))
        .or_else(|| find_ascii_ci(inner, "</span>"))?;
    Some(clean_whitespace(&decode_entities(&strip_html(
        &inner[..end],
    ))))
}

fn extract_attr(tag: &str, attr: &str) -> Option<String> {
    let needle = format!("{attr}=");
    let pos = find_ascii_ci(tag, &needle)?;
    let rest = tag[pos + needle.len()..].trim_start();
    let quote = rest.as_bytes().first().copied()?;
    if quote == b'"' || quote == b'\'' {
        let inner = &rest[1..];
        let end = inner.find(quote as char)?;
        Some(inner[..end].to_owned())
    } else {
        let end = rest
            .find(|c: char| c.is_whitespace() || c == '>')
            .unwrap_or(rest.len());
        Some(rest[..end].to_owned())
    }
}

fn unwrap_ddg_redirect(href: &str) -> String {
    let normalized = if href.starts_with("//") {
        format!("https:{href}")
    } else {
        href.to_owned()
    };
    if let Ok(parsed) = Url::parse(&normalized) {
        for (key, value) in parsed.query_pairs() {
            if key == "uddg" && !value.is_empty() {
                return value.into_owned();
            }
        }
    }
    normalized
}

fn extract_title(html: &str) -> Option<String> {
    let start = find_ascii_ci(html, "<title")?;
    let after = &html[start + 6..];
    let gt = after.find('>')?;
    let inner = &after[gt + 1..];
    let end = find_ascii_ci(inner, "</title>")?;
    let title = clean_whitespace(&decode_entities(&strip_html(&inner[..end])));
    (!title.is_empty()).then_some(title)
}

fn extract_html_text(html: &str) -> String {
    let cleaned = strip_blocks(html);
    let mut out = String::with_capacity(cleaned.len().min(MAX_TEXT_BYTES));
    let bytes = cleaned.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'<' {
            let Some(rel_end) = cleaned[index..].find('>') else {
                break;
            };
            let tag = &cleaned[index + 1..index + rel_end];
            if is_block_tag(tag) {
                out.push('\n');
            }
            index += rel_end + 1;
        } else {
            let next_tag = cleaned[index..]
                .find('<')
                .map_or(bytes.len(), |offset| index + offset);
            out.push_str(&cleaned[index..next_tag]);
            index = next_tag;
        }
    }
    normalize_lines(&decode_entities(&out))
}

fn strip_blocks(html: &str) -> String {
    let mut result = String::with_capacity(html.len());
    let mut rest = html;
    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            result.push_str(rest);
            break;
        };
        result.push_str(&rest[..lt]);
        let tag_slice = &rest[lt..];
        if tag_slice.starts_with("<!--") {
            match tag_slice.find("-->") {
                Some(end) => rest = &tag_slice[end + 3..],
                None => break,
            }
            continue;
        }
        if let Some(skip_tag) = skipped_block_tag(tag_slice) {
            let close = format!("</{skip_tag}");
            match find_ascii_ci(&tag_slice[1..], &close) {
                Some(close_pos) => {
                    let after_close = &tag_slice[1 + close_pos..];
                    match after_close.find('>') {
                        Some(gt) => rest = &after_close[gt + 1..],
                        None => break,
                    }
                }
                None => break,
            }
            continue;
        }
        result.push('<');
        rest = &tag_slice[1..];
    }
    result
}

fn skipped_block_tag(slice: &str) -> Option<&'static str> {
    let lower_prefix: String = slice
        .chars()
        .take(12)
        .collect::<String>()
        .to_ascii_lowercase();
    for tag in ["script", "style", "noscript", "svg", "template", "head"] {
        let prefix = format!("<{tag}");
        if let Some(after) = lower_prefix.strip_prefix(&prefix)
            && after
                .chars()
                .next()
                .is_none_or(|c| c.is_whitespace() || c == '>' || c == '/')
        {
            return Some(tag);
        }
    }
    None
}

fn is_block_tag(tag: &str) -> bool {
    let name = tag
        .trim_start()
        .trim_start_matches('/')
        .split(|c: char| c.is_whitespace() || c == '/')
        .next()
        .unwrap_or_default();
    matches!(
        name.to_ascii_lowercase().as_str(),
        "p" | "div"
            | "br"
            | "li"
            | "ul"
            | "ol"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "tr"
            | "section"
            | "article"
            | "header"
            | "footer"
            | "main"
            | "blockquote"
            | "pre"
            | "hr"
    )
}

fn strip_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_tag = false;
    for ch in text.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let Some(semi) = after.find(';').filter(|pos| *pos <= 12) else {
            out.push('&');
            rest = after;
            continue;
        };
        let entity = &after[..semi];
        if let Some(decoded) = decode_entity(entity) {
            out.push(decoded);
            rest = &after[semi + 1..];
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

fn decode_entity(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        "ndash" => Some('-'),
        "mdash" => Some('-'),
        "hellip" => Some('.'),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            u32::from_str_radix(&entity[2..], 16)
                .ok()
                .and_then(char::from_u32)
        }
        _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
        _ => None,
    }
}

fn clean_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_lines(text: &str) -> String {
    let mut lines = Vec::new();
    for raw_line in text.lines() {
        let line = clean_whitespace(raw_line);
        if !line.is_empty() {
            lines.push(line);
        }
    }
    lines.join("\n")
}

fn truncate_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn find_ascii_ci(haystack: &str, needle: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || n.len() > h.len() {
        return None;
    }
    h.windows(n.len())
        .position(|window| window.eq_ignore_ascii_case(n))
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    async fn mock_http_server(responses: Vec<(String, &'static str, String)>) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for (status, content_type, body) in responses {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut req = [0u8; 4096];
                let _ = stream.read(&mut req).await;
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        addr
    }

    #[tokio::test]
    async fn bing_rss_mock_search_parses_real_titles_urls_and_snippets() {
        let rss = r#"<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
<item>
  <title>Rust Programming Language</title>
  <link>https://www.rust-lang.org/</link>
  <description>A language empowering everyone &amp; everywhere.</description>
</item>
<item>
  <title><![CDATA[Cargo Book & Guide]]></title>
  <link>https://doc.rust-lang.org/cargo/</link>
  <description>The <b>Rust</b> package manager.</description>
</item>
</channel></rss>"#
            .to_owned();
        let addr =
            mock_http_server(vec![("200 OK".to_owned(), "text/xml; charset=utf-8", rss)]).await;
        let client = build_client().unwrap();
        let results = search_open(
            &client,
            "rust",
            5,
            &format!("http://{addr}/search"),
            &format!("http://{addr}/ddg"),
            &format!("http://{addr}/wiki"),
        )
        .await
        .unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].title, "Rust Programming Language");
        assert_eq!(results[0].url, "https://www.rust-lang.org/");
        assert_eq!(
            results[0].snippet,
            "A language empowering everyone & everywhere."
        );
        assert_eq!(results[1].title, "Cargo Book & Guide");
        assert_eq!(results[1].url, "https://doc.rust-lang.org/cargo/");
        assert_eq!(results[1].snippet, "The Rust package manager.");
    }

    #[tokio::test]
    async fn open_search_falls_back_through_ddg_and_wikipedia() {
        let wiki_json = json!({
            "query": {
                "search": [{
                    "title": "Rust (programming language)",
                    "pageid": 29414838,
                    "snippet": "<span class=\"searchmatch\">Rust</span> is a systems language."
                }]
            }
        })
        .to_string();
        let addr = mock_http_server(vec![
            (
                "503 Service Unavailable".to_owned(),
                "text/plain",
                String::new(),
            ),
            (
                "202 Accepted".to_owned(),
                "text/html",
                "<html>challenge</html>".to_owned(),
            ),
            ("200 OK".to_owned(), "application/json", wiki_json),
        ])
        .await;
        let client = build_client().unwrap();
        let results = search_open(
            &client,
            "rust",
            3,
            &format!("http://{addr}/bing"),
            &format!("http://{addr}/ddg"),
            &format!("http://{addr}/wiki"),
        )
        .await
        .unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "Rust (programming language)");
        assert_eq!(results[0].url, "https://en.wikipedia.org/?curid=29414838");
        assert_eq!(results[0].snippet, "Rust is a systems language.");
    }

    #[test]
    fn ddg_html_parser_extracts_redirected_urls_and_snippets() {
        let html = r##"
<div class="result">
  <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">Example &amp; Docs</a>
  <a class="result__snippet" href="#">Read the <b>official</b> guide.</a>
</div>"##;
        let results = parse_ddg_html(html, 5);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "Example & Docs");
        assert_eq!(results[0].url, "https://example.com/docs");
        assert_eq!(results[0].snippet, "Read the official guide.");
    }

    #[tokio::test]
    async fn web_fetch_rejects_loopback_metadata_and_private_ips() {
        for url in [
            "http://127.0.0.1:8080/",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/admin",
            "http://192.168.1.1/",
            "http://172.16.0.1/",
            "http://[::1]/",
            "http://localhost:3000/",
            "file:///etc/passwd",
        ] {
            let err = fetch(url).await.unwrap_err();
            assert!(
                err.contains("cannot be opened") || err.contains("only http and https"),
                "{url} -> {err}"
            );
        }
    }

    #[tokio::test]
    async fn web_fetch_extracts_clean_title_and_text_and_blocks_private_redirect() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut req = [0u8; 4096];
            let _ = stream.read(&mut req).await;
            let body = "<!doctype html><html><head><title>Hello &amp; World</title><style>body{color:red}</style></head><body><script>alert(1)</script><h1>Welcome</h1><p>First paragraph.</p><p>Second &quot;quoted&quot; line.</p></body></html>";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.shutdown().await;

            let (mut stream, _) = listener.accept().await.unwrap();
            let _ = stream.read(&mut req).await;
            let resp = "HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.shutdown().await;
        });

        let public_url = format!("http://example.test:{}/page", addr.port());
        let expected_page = public_url.clone();
        let fetched = fetch_with(&public_url, |candidate| {
            let candidate = candidate.to_owned();
            let expected = expected_page.clone();
            Box::pin(async move {
                if candidate == expected {
                    Ok((Url::parse(&candidate).unwrap(), vec![addr]))
                } else {
                    resolve_public_web_address(&candidate).await
                }
            })
        })
        .await
        .unwrap();
        assert!(fetched.contains("Title: Hello & World"), "{fetched}");
        assert!(
            fetched.contains("Welcome\nFirst paragraph.\nSecond \"quoted\" line."),
            "{fetched}"
        );
        assert!(!fetched.contains("alert(1)"), "{fetched}");
        assert!(!fetched.contains("color:red"), "{fetched}");

        let redirect_url = format!("http://example.test:{}/redirect", addr.port());
        let expected_redirect = redirect_url.clone();
        let err = fetch_with(&redirect_url, |candidate| {
            let candidate = candidate.to_owned();
            let expected = expected_redirect.clone();
            Box::pin(async move {
                if candidate == expected {
                    Ok((Url::parse(&candidate).unwrap(), vec![addr]))
                } else {
                    resolve_public_web_address(&candidate).await
                }
            })
        })
        .await
        .unwrap_err();
        assert!(err.contains("cannot be opened"), "{err}");
    }

    #[tokio::test]
    #[ignore = "live network smoke test"]
    async fn live_web_search_returns_real_results() {
        let output = search("Rust programming language", 3, &SearchKeys::default())
            .await
            .unwrap();
        println!("{output}");
        assert!(output.contains("1. "), "{output}");
        assert!(output.contains("https://"), "{output}");
        assert!(!output.contains("No web results found"), "{output}");
    }
}
