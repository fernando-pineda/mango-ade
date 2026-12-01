use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use url::{Host, Url};

pub(crate) async fn public_web_address(text: &str) -> Result<Url, String> {
    resolve_public_web_address(text).await.map(|(url, _)| url)
}

pub(crate) async fn resolve_public_web_address(
    text: &str,
) -> Result<(Url, Vec<SocketAddr>), String> {
    let url =
        Url::parse(text).map_err(|error| format!("{text:?} is not a web address: {error}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("only http and https addresses can be opened".to_owned());
    }
    let port = url.port_or_known_default().unwrap_or(443);
    let addresses: Vec<SocketAddr> = match url.host() {
        Some(Host::Ipv4(address)) => vec![SocketAddr::new(IpAddr::V4(address), port)],
        Some(Host::Ipv6(address)) => vec![SocketAddr::new(IpAddr::V6(address), port)],
        Some(Host::Domain(domain)) => {
            let domain = domain.trim_end_matches('.').to_ascii_lowercase();
            if domain == "localhost" || domain.ends_with(".localhost") || domain.ends_with(".local")
            {
                return Err(local_refused());
            }
            tokio::net::lookup_host((domain.as_str(), port))
                .await
                .map_err(|error| format!("cannot resolve {domain}: {error}"))?
                .collect()
        }
        None => return Err(format!("{text:?} has no host")),
    };
    if addresses.is_empty() || !addresses.iter().all(|address| is_public(&address.ip())) {
        return Err(local_refused());
    }
    Ok((url, addresses))
}

fn local_refused() -> String {
    "addresses on this computer or its local networks cannot be opened".to_owned()
}

fn is_public(address: &IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => is_public_v4(*address),
        IpAddr::V6(address) => match address.to_ipv4_mapped() {
            Some(mapped) => is_public_v4(mapped),
            None => is_public_v6(*address),
        },
    }
}

fn is_public_v4(address: Ipv4Addr) -> bool {
    let [first, second, ..] = address.octets();
    let shared = first == 100 && (64..128).contains(&second);
    let reserved = first == 0 || first >= 240;
    !(address.is_loopback()
        || address.is_private()
        || address.is_link_local()
        || address.is_unspecified()
        || address.is_broadcast()
        || address.is_documentation()
        || address.is_multicast()
        || shared
        || reserved)
}

fn is_public_v6(address: Ipv6Addr) -> bool {
    let first = address.segments()[0];
    let unique_local = first & 0xfe00 == 0xfc00;
    let link_local = first & 0xffc0 == 0xfe80;
    !(address.is_loopback()
        || address.is_unspecified()
        || address.is_multicast()
        || unique_local
        || link_local)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn public_web_addresses_open() {
        for text in ["https://93.184.215.14/", "http://[2606:4700::1111]:8080/x"] {
            assert!(public_web_address(text).await.is_ok(), "{text}");
        }
    }

    #[tokio::test]
    async fn files_and_local_addresses_are_refused() {
        for text in [
            "file:///etc/hostname",
            "chrome://settings",
            "javascript:alert(1)",
            "http://localhost:6080/",
            "http://app.localhost/",
            "http://printer.local/",
            "http://127.0.0.1:9333/json",
            "http://2130706433/",
            "http://0x7f.1/",
            "http://0.0.0.0:6080/",
            "http://10.1.2.3/",
            "http://172.16.0.1/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data",
            "http://100.100.100.100/",
            "http://[::1]:6080/",
            "http://[::ffff:127.0.0.1]/",
            "http://[fd00::1]/",
            "http://[fe80::1]/",
        ] {
            assert!(public_web_address(text).await.is_err(), "{text}");
        }
    }
}
