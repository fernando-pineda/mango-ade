const MAX_ERROR_BYTES: usize = 512;
const MAX_REASON_CHARS: usize = 160;
const TRANSIENT_HTTP_STATUSES: &[u16] = &[429, 500, 502, 503, 504, 520, 522, 524];
const TRANSIENT_PHRASES: &[&str] = &[
    "timed out",
    "gateway timeout",
    "gateway time-out",
    "request timeout",
    "read timeout",
    "connect timeout",
    "operation timeout",
    "a timeout occurred",
    "connection reset",
    "broken pipe",
    "temporarily unavailable",
    "service unavailable",
    "bad gateway",
    "too many requests",
    "econnreset",
    "etimedout",
    "web server is returning an unknown error",
];

pub fn sanitize_provider_error(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "upstream provider error".to_owned();
    }
    if looks_like_html(trimmed) {
        return format_html_error(trimmed);
    }
    bound_error_text(trimmed, MAX_ERROR_BYTES)
}

pub fn is_transient_provider_error(raw: &str) -> bool {
    if let Some(status) = extract_http_status(raw)
        && TRANSIENT_HTTP_STATUSES.contains(&status)
    {
        return true;
    }
    let lower = raw.to_ascii_lowercase();
    TRANSIENT_PHRASES
        .iter()
        .any(|phrase| lower.contains(phrase))
}

fn looks_like_html(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    lower.contains("<!doctype html")
        || has_tag(&lower, "html")
        || lower.contains("</html>")
        || (has_tag(&lower, "head") && (has_tag(&lower, "title") || lower.contains("</head>")))
        || (has_tag(&lower, "body")
            && (lower.contains("</body>") || has_tag(&lower, "div") || has_tag(&lower, "h1")))
        || (has_tag(&lower, "style") && lower.contains("</style>"))
        || (has_tag(&lower, "script") && lower.contains("</script>"))
        || lower.contains("cf-wrapper")
        || lower.contains("cf-error-")
}

fn has_tag(lower: &str, tag: &str) -> bool {
    let open = format!("<{tag}");
    let mut start = 0;
    while let Some(offset) = lower[start..].find(&open) {
        let after = start + offset + open.len();
        match lower.as_bytes().get(after) {
            Some(b'>' | b'/' | b' ' | b'\t' | b'\n' | b'\r') => return true,
            _ => start = after,
        }
    }
    false
}

fn format_html_error(raw: &str) -> String {
    let title = extract_tag_text(raw, "title");
    let heading = extract_tag_text(raw, "h1").or_else(|| extract_tag_text(raw, "h2"));
    let status = title
        .as_deref()
        .and_then(extract_status_from_short_text)
        .or_else(|| extract_http_status(raw));
    let reason = title
        .as_deref()
        .and_then(|text| clean_reason(text, status))
        .or_else(|| {
            heading
                .as_deref()
                .and_then(|text| clean_reason(text, status))
        })
        .or_else(|| status.and_then(default_http_reason).map(str::to_owned));
    match (status, reason) {
        (Some(code), Some(reason)) => {
            format!("Upstream API error (HTTP {code}: {reason}). Please retry.")
        }
        (Some(code), None) => format!("Upstream API error (HTTP {code}). Please retry."),
        (None, Some(reason)) => format!("Upstream API error ({reason}). Please retry."),
        (None, None) => "Upstream API returned an HTML error page. Please retry.".to_owned(),
    }
}

fn extract_http_status(raw: &str) -> Option<u16> {
    let html = looks_like_html(raw);
    if html
        && let Some(title) = extract_tag_text(raw, "title")
        && let Some(code) = extract_status_from_short_text(&title)
    {
        return Some(code);
    }
    let cleaned = if html {
        strip_html_markup(raw)
    } else {
        raw.to_owned()
    };
    extract_prefixed_status(&cleaned, html)
}

fn extract_status_from_short_text(text: &str) -> Option<u16> {
    extract_prefixed_status(text, false).or_else(|| find_standalone_http_status(text))
}

fn extract_prefixed_status(text: &str, allow_bare_transient: bool) -> Option<u16> {
    let lower = text.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    const MARKERS: &[&str] = &[
        "http/2 ",
        "http/1.1 ",
        "http/1.0 ",
        "http status",
        "http error",
        "http ",
        "status_code",
        "statuscode",
        "status code",
        "error code",
        "status",
        "error",
        "code",
    ];
    for marker in MARKERS {
        let mut cursor = 0;
        while let Some(pos) = lower[cursor..].find(marker) {
            let match_start = cursor + pos;
            let start = match_start + marker.len();
            cursor = start;
            if match_start > 0 && bytes[match_start - 1].is_ascii_alphanumeric() {
                continue;
            }
            let rest = &lower[start..];
            let trimmed = rest.trim_start_matches([' ', ':', '=', '-', '(', '\t']);
            if let Some(code) = leading_http_status(trimmed) {
                return Some(code);
            }
        }
    }
    for (idx, _) in lower.match_indices(':') {
        if idx >= 3 {
            let candidate = &lower[idx - 3..idx];
            let prev_ok = idx == 3 || !bytes[idx - 4].is_ascii_alphanumeric();
            if prev_ok && let Some(code) = parse_http_status(candidate) {
                return Some(code);
            }
        }
    }
    if allow_bare_transient {
        for status in TRANSIENT_HTTP_STATUSES {
            let token = status.to_string();
            if has_standalone_token(&lower, &token) {
                return Some(*status);
            }
        }
    }
    None
}

fn find_standalone_http_status(text: &str) -> Option<u16> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        if bytes[i..i + 3].iter().all(u8::is_ascii_digit) {
            let prev_ok = i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'#');
            let next_ok = i + 3 == bytes.len() || !bytes[i + 3].is_ascii_alphanumeric();
            if prev_ok
                && next_ok
                && let Some(code) = parse_http_status(&text[i..i + 3])
            {
                return Some(code);
            }
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    None
}

fn has_standalone_token(text: &str, token: &str) -> bool {
    let bytes = text.as_bytes();
    let mut start = 0;
    while let Some(offset) = text[start..].find(token) {
        let idx = start + offset;
        let end = idx + token.len();
        let prev_ok = idx == 0
            || (!bytes[idx - 1].is_ascii_alphanumeric()
                && bytes[idx - 1] != b'#'
                && bytes[idx - 1] != b'.');
        let next_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if prev_ok && next_ok {
            return true;
        }
        start = end;
    }
    false
}

fn leading_http_status(text: &str) -> Option<u16> {
    if text.len() < 3 {
        return None;
    }
    let bytes = text.as_bytes();
    if !bytes[..3].iter().all(u8::is_ascii_digit) {
        return None;
    }
    if bytes.len() > 3 && bytes[3].is_ascii_alphanumeric() {
        return None;
    }
    parse_http_status(&text[..3])
}

fn parse_http_status(digits: &str) -> Option<u16> {
    let code = digits.parse::<u16>().ok()?;
    (400..=599).contains(&code).then_some(code)
}

fn extract_tag_text(raw: &str, tag: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut cursor = 0;
    while let Some(pos) = lower[cursor..].find(&open) {
        let start = cursor + pos;
        let after_name = start + open.len();
        match lower.as_bytes().get(after_name) {
            Some(b'>' | b' ' | b'\t' | b'\n' | b'\r') => {}
            _ => {
                cursor = after_name;
                continue;
            }
        }
        let open_end = lower[after_name..].find('>')? + after_name + 1;
        let close_start = lower[open_end..].find(&close)? + open_end;
        let inner = strip_tags(&raw[open_end..close_start]);
        let decoded = decode_entities(&inner);
        let collapsed = collapse_whitespace(&decoded);
        if !collapsed.is_empty() {
            return Some(collapsed);
        }
        cursor = close_start + close.len();
    }
    None
}

fn strip_html_markup(raw: &str) -> String {
    let without_style = remove_blocks(raw, "style");
    let without_script = remove_blocks(&without_style, "script");
    let plain = strip_tags(&without_script);
    collapse_whitespace(&decode_entities(&plain))
}

fn remove_blocks(raw: &str, tag: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(raw.len());
    let mut cursor = 0;
    while let Some(pos) = lower[cursor..].find(&open) {
        let start = cursor + pos;
        let after_name = start + open.len();
        if !matches!(
            lower.as_bytes().get(after_name),
            Some(b'>' | b' ' | b'\t' | b'\n' | b'\r')
        ) {
            out.push_str(&raw[cursor..after_name]);
            cursor = after_name;
            continue;
        }
        out.push_str(&raw[cursor..start]);
        out.push(' ');
        if let Some(end_rel) = lower[after_name..].find(&close) {
            cursor = after_name + end_rel + close.len();
        } else {
            return out;
        }
    }
    out.push_str(&raw[cursor..]);
    out
}

fn strip_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn decode_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_reason(text: &str, status: Option<u16>) -> Option<String> {
    let mut candidate = text.trim();
    if let Some((_, right)) = candidate.rsplit_once('|') {
        let right = right.trim();
        if !right.is_empty() {
            candidate = right;
        }
    }
    let mut owned = candidate.to_owned();
    if let Some(code) = status {
        let code_str = code.to_string();
        for prefix in [
            format!("HTTP {code_str}"),
            format!("http {code_str}"),
            format!("Error code {code_str}"),
            format!("error code {code_str}"),
            format!("Error {code_str}"),
            format!("error {code_str}"),
            code_str,
        ] {
            if let Some(rest) = owned.strip_prefix(&prefix) {
                owned = rest
                    .trim_start_matches([' ', ':', '-', '—', '–', '|'])
                    .to_owned();
                break;
            }
        }
    }
    let trimmed = owned.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("error")
        || trimmed.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let truncated: String = trimmed.chars().take(MAX_REASON_CHARS).collect();
    Some(truncated.trim().to_owned())
}

fn default_http_reason(status: u16) -> Option<&'static str> {
    match status {
        429 => Some("Too Many Requests"),
        500 => Some("Internal Server Error"),
        502 => Some("Bad Gateway"),
        503 => Some("Service Unavailable"),
        504 => Some("Gateway Timeout"),
        520 => Some("Web server is returning an unknown error"),
        521 => Some("Web server is down"),
        522 => Some("Connection timed out"),
        523 => Some("Origin is unreachable"),
        524 => Some("A timeout occurred"),
        _ => None,
    }
}

fn bound_error_text(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let suffix = "...";
    let limit = max_bytes.saturating_sub(suffix.len());
    let mut end = limit.min(text.len());
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    let slice = &text[..end];
    let trimmed = slice
        .rfind(char::is_whitespace)
        .filter(|&pos| pos >= end / 2)
        .map_or(slice, |pos| &slice[..pos])
        .trim_end();
    format!("{trimmed}{suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_cloudflare_520_html_page() {
        let raw = r#"the agent refused session/prompt: API error occurred: Status 520
<!DOCTYPE html>
<html class="no-js" lang="en-US">
<head>
<title>api.provider.example | 520: Web server is returning an unknown error</title>
<style type="text/css">body { font-weight: 500; color: #333; }</style>
</head>
<body>
<div id="cf-wrapper">
  <h1>Error 520</h1>
  <p>Web server is returning an unknown error</p>
</div>
</body>
</html>"#;

        assert!(is_transient_provider_error(raw));
        let sanitized = sanitize_provider_error(raw);
        assert_eq!(
            sanitized,
            "Upstream API error (HTTP 520: Web server is returning an unknown error). Please retry."
        );
        assert!(!sanitized.contains("<html"));
        assert!(!sanitized.contains("<!DOCTYPE"));
        assert!(!sanitized.contains("font-weight"));
    }

    #[test]
    fn sanitizes_gateway_html_pages_and_strips_markup() {
        let raw = "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>";
        assert!(is_transient_provider_error(raw));
        assert_eq!(
            sanitize_provider_error(raw),
            "Upstream API error (HTTP 502: Bad Gateway). Please retry."
        );

        let no_title = "<!doctype html><html><body><style>.a{font-weight:500}</style><h1>504 Gateway Time-out</h1></body></html>";
        assert!(is_transient_provider_error(no_title));
        assert_eq!(
            sanitize_provider_error(no_title),
            "Upstream API error (HTTP 504: Gateway Time-out). Please retry."
        );
    }

    #[test]
    fn classifies_transient_http_and_network_errors() {
        for sample in [
            "HTTP 520 error",
            "Status 502 Bad Gateway",
            "503 Service Temporarily Unavailable",
            "Error 504 Gateway Timeout",
            "HTTP 500 Internal Server Error",
            "status code 429 rate limit exceeded",
            "Error 522: Connection timed out",
            "Error 524: A timeout occurred",
            "request timed out after 30s",
            "connection reset by peer",
            "write failed: broken pipe",
            "service temporarily unavailable",
            "read ECONNRESET",
            "connect ETIMEDOUT",
        ] {
            assert!(
                is_transient_provider_error(sample),
                "expected transient: {sample}"
            );
        }

        for sample in [
            "the agent refused session/prompt: overloaded",
            "the agent stopped: invalid argument",
            "HTTP 401 Unauthorized",
            "HTTP 400 Bad Request: missing field",
            "HTTP 403 Forbidden",
            "HTTP 404 Not Found",
            "unknown error",
            "width: 500px",
        ] {
            assert!(
                !is_transient_provider_error(sample),
                "expected non-transient: {sample}"
            );
        }
    }

    #[test]
    fn preserves_short_non_html_errors_and_bounds_huge_payloads() {
        let short = "the agent refused session/prompt: overloaded";
        assert_eq!(sanitize_provider_error(short), short);

        let huge = format!("provider error: {}", "x".repeat(4096));
        let bounded = sanitize_provider_error(&huge);
        assert!(bounded.len() <= MAX_ERROR_BYTES);
        assert!(bounded.ends_with("..."));
    }
}
