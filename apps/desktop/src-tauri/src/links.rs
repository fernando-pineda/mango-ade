use tauri::{AppHandle, Runtime, Url};
use tauri_plugin_opener::OpenerExt;

use crate::place::CommandError;

pub(crate) fn validate_external_url(url: &str) -> Result<Url, CommandError> {
    let url = Url::parse(url).map_err(|_| CommandError::BadInput("not a URL"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(CommandError::BadInput("only http and https links open"));
    }
    Ok(url)
}

pub fn open_url<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), CommandError> {
    let url = validate_external_url(url)?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|error| CommandError::Refused(format!("cannot open url: {error}")))
}

#[cfg(test)]
mod tests {
    use super::validate_external_url;
    use crate::place::CommandError;

    #[test]
    fn validate_external_url_accepts_http_and_https() {
        assert_eq!(
            validate_external_url("http://example.com/path?a=1")
                .unwrap()
                .as_str(),
            "http://example.com/path?a=1"
        );
        assert_eq!(
            validate_external_url("https://mango.app/docs#top")
                .unwrap()
                .as_str(),
            "https://mango.app/docs#top"
        );
    }

    #[test]
    fn validate_external_url_rejects_disallowed_schemes_and_invalid_urls() {
        assert!(matches!(
            validate_external_url("javascript:alert(1)"),
            Err(CommandError::BadInput("only http and https links open"))
        ));
        assert!(matches!(
            validate_external_url("file:///etc/passwd"),
            Err(CommandError::BadInput("only http and https links open"))
        ));
        assert!(matches!(
            validate_external_url("data:text/html,hi"),
            Err(CommandError::BadInput("only http and https links open"))
        ));
        assert!(matches!(
            validate_external_url("not a url"),
            Err(CommandError::BadInput("not a URL"))
        ));
    }
}
