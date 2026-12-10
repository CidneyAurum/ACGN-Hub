use reqwest::{redirect::Policy, Client, Method, Url};
use serde_json::Value;
use std::{sync::OnceLock, time::Duration};

const MAX_SOURCE_BYTES: usize = 2 * 1024 * 1024;
const PUBLIC_XIFAN_KEY: &str = include_str!("../../src/infrastructure/video/xifan-public-key.txt");
static CATALOGUE_CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();

#[derive(Debug, PartialEq, Eq)]
enum SourceReply {
    Html,
    Json,
    Xifan,
}

fn keyword(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 160 && !value.chars().any(char::is_control)
}

fn decimal(value: &str) -> bool {
    !value.is_empty() && value.len() <= 15 && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn source_id(value: &str) -> bool {
    decimal(value) && !value.starts_with('0')
}

fn source_path_id(path: &str, prefix: &str, suffix: &str) -> bool {
    path.strip_prefix(prefix)
        .and_then(|value| value.strip_suffix(suffix))
        .is_some_and(source_id)
}

fn seven_color_episode(path: &str) -> bool {
    let Some(value) = path
        .strip_prefix("/vodplay/")
        .and_then(|value| value.strip_suffix(".html"))
    else {
        return false;
    };
    let mut pieces = value.split('-');
    pieces.next().is_some_and(source_id)
        && pieces.next().is_some_and(decimal)
        && pieces.next().is_some_and(decimal)
        && pieces.next().is_none()
}

fn allowed_request(
    provider: &str,
    url: &Url,
    method: &Method,
    body: Option<&Value>,
) -> Option<SourceReply> {
    if url.scheme() != "https"
        || url.port().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let path = url.path();
    let query: Vec<_> = url.query_pairs().collect();
    let value = |key: &str| {
        query
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_ref())
    };
    match (provider, url.host_str()?, method.as_str()) {
        ("girigiri", "m3u8.girigirilove.com", "GET") if body.is_none() => match path {
            "/api.php/Vod/get_list"
                if query.len() == 3
                    && value("vod_name").is_some_and(keyword)
                    && value("offset") == Some("0")
                    && value("limit") == Some("24") =>
            {
                Some(SourceReply::Json)
            }
            "/api.php/Vod/get_detail"
                if query.len() == 1 && value("vod_id").is_some_and(source_id) =>
            {
                Some(SourceReply::Json)
            }
            _ => None,
        },
        ("7sefun", "www.7sefun.top", "GET") if body.is_none() => {
            let search = path == "/vodsearch/-------------.html"
                && query.len() == 1
                && value("wd").is_some_and(keyword);
            let page = query.is_empty()
                && (source_path_id(path, "/voddetail/", ".html") || seven_color_episode(path));
            (search || page).then_some(SourceReply::Html)
        }
        ("age", "www.agedm.io", "GET") if body.is_none() => {
            let search =
                path == "/search" && query.len() == 1 && value("query").is_some_and(keyword);
            let page = query.is_empty()
                && (source_path_id(path, "/detail/", "")
                    || source_path_id(path, "/detail/", ".html"));
            (search || page).then_some(SourceReply::Html)
        }
        ("xfdmnext", "api.xifanacg.com", "POST") if query.is_empty() => {
            let body = body?.as_object()?;
            let valid = match path {
                "/rest/v1/rpc/search_animes" => {
                    body.len() == 3
                        && body
                            .get("search_term")
                            .and_then(Value::as_str)
                            .is_some_and(keyword)
                        && body.get("page_number").and_then(Value::as_u64) == Some(1)
                        && body.get("items_per_page").and_then(Value::as_u64) == Some(24)
                }
                "/rest/v1/rpc/get_anime_detail" => {
                    body.len() == 1
                        && body
                            .get("p_id")
                            .and_then(Value::as_u64)
                            .is_some_and(|id| (1..=9_007_199_254_740_991).contains(&id))
                }
                _ => false,
            };
            valid.then_some(SourceReply::Xifan)
        }
        _ => None,
    }
}

#[tauri::command]
pub async fn builtin_anime_source_request(
    provider: String,
    url: String,
    method: String,
    body: Option<String>,
) -> Result<String, String> {
    const INVALID_REQUEST: &str = "内置片源的请求不受支持。";
    if url.len() > 4096 || body.as_ref().is_some_and(|text| text.len() > 1024) {
        return Err(INVALID_REQUEST.into());
    }
    let url = Url::parse(&url).map_err(|_| INVALID_REQUEST)?;
    let method = Method::from_bytes(method.as_bytes()).map_err(|_| INVALID_REQUEST)?;
    let body = body
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| INVALID_REQUEST)?;
    let reply = allowed_request(&provider, &url, &method, body.as_ref()).ok_or(INVALID_REQUEST)?;
    let client = CATALOGUE_CLIENT
        .get_or_init(|| {
            Client::builder()
                .redirect(Policy::none())
                .referer(false)
                .user_agent(crate::network::USER_AGENT)
                .connect_timeout(Duration::from_secs(6))
                .timeout(Duration::from_secs(12))
                .build()
        })
        .as_ref()
        .map_err(|_| "无法建立片源连接。")?;
    let mut request = client.request(method, url).header(
        "Accept",
        if reply == SourceReply::Html {
            "text/html"
        } else {
            "application/json"
        },
    );
    if reply == SourceReply::Xifan {
        request = request.header("apikey", PUBLIC_XIFAN_KEY.trim());
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let mut response = request
        .send()
        .await
        .map_err(|error| crate::network::request_error(&error))?;
    if !response.status().is_success() {
        return Err(format!("片源返回 HTTP {}。", response.status().as_u16()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_SOURCE_BYTES as u64)
    {
        return Err("片源响应过大。".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| crate::network::request_error(&error))?
    {
        if chunk.len() > MAX_SOURCE_BYTES - data.len() {
            return Err("片源响应过大。".into());
        }
        data.extend_from_slice(&chunk);
    }
    if data.is_empty() {
        return Err("片源没有返回内容。".into());
    }
    Ok(String::from_utf8_lossy(&data).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn restricts_requests_to_the_bundled_catalogues() {
        let get = |provider, address| {
            allowed_request(provider, &Url::parse(address).unwrap(), &Method::GET, None)
        };
        assert_eq!(
            get(
                "girigiri",
                "https://m3u8.girigirilove.com/api.php/Vod/get_detail?vod_id=1091"
            ),
            Some(SourceReply::Json)
        );
        assert_eq!(
            get("7sefun", "https://www.7sefun.top/vodplay/1091-1-1.html"),
            Some(SourceReply::Html)
        );
        assert_eq!(
            get("age", "https://www.agedm.io/detail/20230001"),
            Some(SourceReply::Html)
        );
        assert_eq!(get("girigiri", "https://m3u8.girigirilove.com/api.php/Vod/get_list?vod_name=x&offset=0&limit=24&extra=x"), None);
        assert_eq!(
            get(
                "7sefun",
                "https://www.7sefun.top/vodplay/1091-1-1.html?redirect=elsewhere"
            ),
            None
        );
        assert_eq!(
            get(
                "7sefun",
                "https://www.7sefun.example.org/vodplay/1091-1-1.html"
            ),
            None
        );
        let url = Url::parse("https://api.xifanacg.com/rest/v1/rpc/get_anime_detail").unwrap();
        assert_eq!(
            allowed_request("xfdmnext", &url, &Method::POST, Some(&json!({"p_id":1548}))),
            Some(SourceReply::Xifan)
        );
        assert_eq!(
            allowed_request(
                "xfdmnext",
                &url,
                &Method::POST,
                Some(&json!({"p_id":1548,"api":"extra"}))
            ),
            None
        );
    }
}
