use std::pin::Pin;
use std::sync::Once;
use std::time::Duration;

use mango_protocol::widgets::MAX_VALUE_BYTES;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::Value;

use crate::eval::pick;
use crate::schema::{HttpMethod, Source};

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 10;

static RUSTLS_PROVIDER: Once = Once::new();

pub type Fetched<'a> = Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>>;

pub trait Resolver: Send + Sync + 'static {
    fn app_backend<'a>(&'a self, slug: &'a str, method: &'a str, params: String) -> Fetched<'a>;
    fn secret<'a>(&'a self, name: &'a str) -> Fetched<'a>;
}

pub struct NoResolver;

impl Resolver for NoResolver {
    fn app_backend<'a>(&'a self, slug: &'a str, _method: &'a str, _params: String) -> Fetched<'a> {
        Box::pin(async move { Err(format!("no Mango App backend for {slug:?} here")) })
    }

    fn secret<'a>(&'a self, name: &'a str) -> Fetched<'a> {
        Box::pin(async move { Err(format!("no vault entry {name:?} here")) })
    }
}

pub fn client() -> reqwest::Client {
    RUSTLS_PROVIDER.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::custom(same_origin))
        .build()
        .unwrap_or_default()
}

fn same_origin(attempt: reqwest::redirect::Attempt<'_>) -> reqwest::redirect::Action {
    let first = attempt.previous().first().map(reqwest::Url::origin);
    if attempt.previous().len() > MAX_REDIRECTS {
        attempt.error("too many redirects")
    } else if first.is_some_and(|origin| origin == attempt.url().origin()) {
        attempt.follow()
    } else {
        attempt.stop()
    }
}

pub async fn fetch(
    source: &Source,
    resolver: &dyn Resolver,
    http: &reqwest::Client,
) -> Result<Value, String> {
    match source {
        Source::Manual => Err("this widget has no data source".to_owned()),
        Source::AppBackend {
            app_slug,
            method,
            params,
            pick: path,
            ..
        } => {
            let params = if params.is_null() {
                "{}".to_owned()
            } else {
                params.to_string()
            };
            let answer = resolver.app_backend(app_slug, method, params).await?;
            if answer.len() > MAX_VALUE_BYTES {
                return Err(too_large());
            }
            let value = serde_json::from_str(&answer)
                .map_err(|error| format!("the app backend did not answer JSON: {error}"))?;
            pick(value, path.as_deref())
        }
        Source::Http {
            url,
            method,
            headers,
            vault_headers,
            body,
            pick: path,
            ..
        } => {
            let mut map = HeaderMap::new();
            for (name, value) in headers {
                insert(&mut map, name, value)?;
            }
            for (name, entry) in vault_headers {
                let secret = resolver.secret(entry).await?;
                insert(&mut map, name, &secret)?;
            }
            let request = match method {
                HttpMethod::Get => http.get(url),
                HttpMethod::Post => http.post(url).json(body.as_ref().unwrap_or(&Value::Null)),
            };
            let mut response = request
                .headers(map)
                .send()
                .await
                .map_err(|error| format!("request failed: {error}"))?;
            if !response.status().is_success() {
                return Err(format!("the server answered {}", response.status()));
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|error| format!("reading the answer failed: {error}"))?
            {
                bytes.extend_from_slice(&chunk);
                if bytes.len() > MAX_VALUE_BYTES {
                    return Err(too_large());
                }
            }
            let value = serde_json::from_slice(&bytes)
                .map_err(|error| format!("the server did not answer JSON: {error}"))?;
            pick(value, path.as_deref())
        }
    }
}

fn insert(map: &mut HeaderMap, name: &str, value: &str) -> Result<(), String> {
    let name = HeaderName::from_bytes(name.as_bytes())
        .map_err(|_| format!("invalid header name {name:?}"))?;
    let mut value = HeaderValue::from_str(value)
        .map_err(|_| format!("invalid value for header {}", name.as_str()))?;
    value.set_sensitive(true);
    map.insert(name, value);
    Ok(())
}

fn too_large() -> String {
    format!("the answer is larger than {MAX_VALUE_BYTES} bytes")
}
