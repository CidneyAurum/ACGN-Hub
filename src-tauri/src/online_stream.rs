use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    Client, Url,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::http::{header, HeaderMap, HeaderValue, Method, Request, Response, StatusCode};
use tokio::sync::{watch, Semaphore};

const MAX_SESSIONS: usize = 12;
const MAX_PLAYLIST_BYTES: usize = 1024 * 1024;
const MAX_PLAYLIST_ITEMS: usize = 12_000;
const MAX_SEGMENT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_VIDEO_READ: u64 = 2 * 1024 * 1024;
const MAX_SEVEN_COLOR_VIDEO_READ: u64 = 256 * 1024;
const MAX_URL_BYTES: usize = 4096;
const MAX_IN_FLIGHT: usize = 10;
const PLAYLIST_TYPE: &str = "application/vnd.apple.mpegurl";
const DNS_ENDPOINT: &str = "https://cloudflare-dns.com/dns-query";

type StreamError = (StatusCode, &'static str);
type StreamResult<T> = Result<T, StreamError>;
const BAD_RANGE: StreamError = (StatusCode::RANGE_NOT_SATISFIABLE, "播放范围无效");
const BAD_SOURCE: StreamError = (StatusCode::BAD_GATEWAY, "片源没有返回可播放的媒体");
const INVALID_MANIFEST: StreamError = (StatusCode::UNPROCESSABLE_ENTITY, "HLS 播放列表格式无效");
const EXPIRED: StreamError = (StatusCode::GONE, "播放会话已关闭");
const BUSY: StreamError = (StatusCode::SERVICE_UNAVAILABLE, "播放会话暂时不可用");
const TOO_LARGE: StreamError = (StatusCode::PAYLOAD_TOO_LARGE, "单次读取的媒体片段太大");

#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum OnlineStreamKind {
    File,
    Hls,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum RemoteKind {
    Video,
    Playlist,
    Segment,
}

impl RemoteKind {
    fn path(self) -> &'static str {
        match self {
            Self::Video => "video",
            Self::Playlist => "index.m3u8",
            Self::Segment => "media",
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct RemoteResource {
    url: Url,
    kind: RemoteKind,
}

#[derive(Default)]
struct Resources {
    entries: Vec<RemoteResource>,
    indices: HashMap<RemoteResource, usize>,
}

impl Resources {
    fn register(&mut self, resource: RemoteResource) -> StreamResult<usize> {
        if let Some(index) = self.indices.get(&resource) {
            return Ok(*index);
        }
        let index = self.entries.len();
        if index >= MAX_PLAYLIST_ITEMS {
            return Err(TOO_LARGE);
        }
        self.indices.insert(resource.clone(), index);
        self.entries.push(resource);
        Ok(index)
    }

    fn truncate(&mut self, len: usize) {
        for resource in self.entries.drain(len..) {
            self.indices.remove(&resource);
        }
    }
}

struct OnlineSession {
    root: RemoteResource,
    items: Mutex<Resources>,
    cancelled: watch::Sender<bool>,
}

static SESSIONS: OnceLock<Mutex<HashMap<String, Arc<OnlineSession>>>> = OnceLock::new();
static ONLINE_CLIENT: OnceLock<Result<Client, ()>> = OnceLock::new();
static PUBLIC_DNS_CLIENT: OnceLock<Result<Client, ()>> = OnceLock::new();
static IN_FLIGHT: Semaphore = Semaphore::const_new(MAX_IN_FLIGHT);

fn sessions() -> &'static Mutex<HashMap<String, Arc<OnlineSession>>> {
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedOnlineStream {
    session_id: String,
    path: &'static str,
}

#[tauri::command]
pub fn prepare_online_stream(
    url: String,
    kind: OnlineStreamKind,
) -> Result<PreparedOnlineStream, String> {
    let url = media_url(url.trim()).ok_or("片源必须是公开的 HTTPS 媒体地址")?;
    let remote_kind = match kind {
        OnlineStreamKind::File => RemoteKind::Video,
        OnlineStreamKind::Hls => RemoteKind::Playlist,
    };
    let (cancelled, _) = watch::channel(false);
    let session = Arc::new(OnlineSession {
        root: RemoteResource {
            url,
            kind: remote_kind,
        },
        items: Mutex::new(Resources::default()),
        cancelled,
    });
    let mut active = sessions().lock().map_err(|_| "播放会话暂时不可用")?;
    if active.len() >= MAX_SESSIONS {
        return Err("播放会话太多，请关闭其它播放器后重试".into());
    }
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "无法创建播放会话")?;
    let session_id: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    if active.contains_key(&session_id) {
        return Err("无法创建唯一播放会话".into());
    }
    active.insert(session_id.clone(), session);
    Ok(PreparedOnlineStream {
        session_id,
        path: remote_kind.path(),
    })
}

#[tauri::command]
pub fn close_online_stream(session_id: String) -> Result<(), String> {
    let removed = sessions()
        .lock()
        .map_err(|_| "播放会话暂时不可用")?
        .remove(&session_id);
    if let Some(session) = removed {
        session.cancelled.send_replace(true);
    }
    Ok(())
}

pub fn reset_online_streams() {
    if let Ok(mut active) = sessions().lock() {
        for (_, session) in active.drain() {
            session.cancelled.send_replace(true);
        }
    }
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => match ip.octets() {
            [0 | 10 | 127 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [192, 168, ..]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _] => false,
            _ => true,
        },
        IpAddr::V6(ip) => {
            let [prefix, second, ..] = ip.segments();
            // Use public unicast only. Drop the protocol, documentation and
            // address-translation ranges that can encode an internal endpoint.
            (0x2000..0x4000).contains(&prefix)
                && prefix != 0x2002
                && prefix != 0x3fff
                && !(prefix == 0x2001 && (second < 0x0200 || second == 0x0db8))
        }
    }
}

fn valid_media_url(url: &Url) -> bool {
    if url.as_str().len() > MAX_URL_BYTES
        || url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let normalized = host.trim_end_matches('.').trim_matches(['[', ']']);
    if let Ok(ip) = normalized.parse::<IpAddr>() {
        return public_ip(ip);
    }
    normalized.contains('.')
        && ![
            ".localhost",
            ".localdomain",
            ".local",
            ".internal",
            ".lan",
            ".home.arpa",
            ".onion",
            ".test",
            ".invalid",
            ".example",
        ]
        .iter()
        .any(|suffix| normalized.ends_with(suffix))
}

fn media_url(value: &str) -> Option<Url> {
    if value.len() > MAX_URL_BYTES {
        return None;
    }
    let mut parsed = Url::parse(value).ok()?;
    parsed.set_fragment(None);
    valid_media_url(&parsed).then_some(parsed)
}

struct MediaDns;

fn benchmark_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => matches!(ip.octets(), [198, 18 | 19, ..]),
        IpAddr::V6(ip) => matches!(ip.segments(), [0x2001, 2, 0, ..]),
    }
}

#[derive(Deserialize)]
struct DnsReply {
    #[serde(rename = "Status")]
    status: u16,
    #[serde(rename = "Answer", default)]
    answers: Vec<DnsAnswer>,
}

#[derive(Deserialize)]
struct DnsAnswer {
    #[serde(rename = "type")]
    record_type: u16,
    data: String,
}

fn verified_dns_addresses(bytes: &[u8], record_type: u16) -> Vec<SocketAddr> {
    let Ok(reply) = serde_json::from_slice::<DnsReply>(bytes) else {
        return Vec::new();
    };
    if reply.status != 0 {
        return Vec::new();
    }
    reply
        .answers
        .into_iter()
        .filter(|answer| answer.record_type == record_type)
        .filter_map(|answer| answer.data.parse::<IpAddr>().ok())
        .filter(|address| public_ip(*address))
        .map(|address| SocketAddr::new(address, 0))
        .take(16)
        .collect()
}

async fn query_public_dns(client: &Client, name: &str, record_type: u16) -> Vec<SocketAddr> {
    let Ok(reply) = client
        .get(DNS_ENDPOINT)
        .query(&[
            ("name", name),
            ("type", if record_type == 1 { "A" } else { "AAAA" }),
        ])
        .header(header::ACCEPT, "application/dns-json")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
    else {
        return Vec::new();
    };
    match limited_body(reply, 32 * 1024).await {
        Ok(bytes) => verified_dns_addresses(&bytes, record_type),
        Err(_) => Vec::new(),
    }
}

async fn resolve_benchmark_alias(name: &str) -> Vec<SocketAddr> {
    let client = PUBLIC_DNS_CLIENT.get_or_init(|| {
        Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve("cloudflare-dns.com", SocketAddr::from(([1, 1, 1, 1], 443)))
            .timeout(Duration::from_secs(5))
            .build()
            .map_err(|_| ())
    });
    let Ok(client) = client else {
        return Vec::new();
    };
    let (mut v4, v6) = tokio::join!(
        query_public_dns(client, name, 1),
        query_public_dns(client, name, 28)
    );
    v4.extend(v6);
    v4
}

impl Resolve for MediaDns {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let local: Vec<_> = tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            let mut addresses: Vec<_> = local
                .iter()
                .copied()
                .filter(|entry| public_ip(entry.ip()))
                .collect();
            // Some VPN DNS resolvers return benchmarking addresses as aliases.
            // Confirm public endpoints before connecting and never dial the alias.
            if addresses.is_empty()
                && !local.is_empty()
                && local.iter().all(|entry| benchmark_address(entry.ip()))
            {
                addresses = resolve_benchmark_alias(name.as_str()).await;
            }
            if addresses.is_empty() {
                return Err(
                    io::Error::new(io::ErrorKind::PermissionDenied, "no public address").into(),
                );
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

fn client() -> StreamResult<&'static Client> {
    ONLINE_CLIENT
        .get_or_init(|| {
            Client::builder()
                // Keep resolution and connection under the same public-address
                // rule for every hop. System proxies resolve targets themselves.
                .no_proxy()
                .https_only(true)
                .dns_resolver(Arc::new(MediaDns))
                .redirect(reqwest::redirect::Policy::custom(|attempt| {
                    if attempt.previous().len() >= 5 || !valid_media_url(attempt.url()) {
                        return attempt.error("invalid public media redirect");
                    }
                    attempt.follow()
                }))
                .referer(false)
                .no_gzip()
                .no_brotli()
                .connect_timeout(Duration::from_secs(9))
                .timeout(Duration::from_secs(25))
                .user_agent(crate::network::USER_AGENT)
                .build()
                .map_err(|_| ())
        })
        .as_ref()
        .map_err(|_| BUSY)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Range {
    From(u64, u64),
    Tail(u64),
}

impl Range {
    fn parse(value: &str, limit: u64, clip: bool) -> StreamResult<Self> {
        let value = value.strip_prefix("bytes=").ok_or(BAD_RANGE)?;
        let (first, last) = value.split_once('-').ok_or(BAD_RANGE)?;
        let parse = |part: &str| {
            if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(BAD_RANGE);
            }
            part.parse::<u64>().map_err(|_| BAD_RANGE)
        };
        if first.is_empty() {
            let length = parse(last)?;
            if length == 0 || (!clip && length > limit) {
                return Err(BAD_RANGE);
            }
            return Ok(Self::Tail(length.min(limit)));
        }
        let start = parse(first)?;
        let cap = start.checked_add(limit - 1).ok_or(BAD_RANGE)?;
        let end = if last.is_empty() { cap } else { parse(last)? };
        if end < start || (!clip && end > cap) {
            return Err(BAD_RANGE);
        }
        Ok(Self::From(start, end.min(cap)))
    }

    fn request_value(self) -> String {
        match self {
            Self::From(start, end) => format!("bytes={start}-{end}"),
            Self::Tail(length) => format!("bytes=-{length}"),
        }
    }

    fn accepts(self, first: u64, last: u64, total: u64, clip: bool) -> bool {
        match self {
            Self::From(start, end) => {
                start == first && (last == end.min(total - 1) || clip && last <= end)
            }
            Self::Tail(length) => first == total.saturating_sub(length) && last == total - 1,
        }
    }
}

fn served_range(value: &str) -> Option<(u64, u64, u64)> {
    let (bounds, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (first, last) = bounds.split_once('-')?;
    let (first, last, total) = (first.parse().ok()?, last.parse().ok()?, total.parse().ok()?);
    (first <= last && last < total).then_some((first, last, total))
}

fn media_content_type(headers: &HeaderMap, resource: &RemoteResource) -> StreamResult<HeaderValue> {
    let path = resource.url.path().to_ascii_lowercase();
    let extension = path.rsplit_once('.').map(|(_, extension)| extension);
    let fallback = match (resource.kind, extension) {
        (_, Some("webm")) => "video/webm",
        (_, Some("ogv")) => "video/ogg",
        (_, Some("mp4" | "m4v" | "m4s")) => "video/mp4",
        (RemoteKind::Segment, Some("ts")) => "video/mp2t",
        (RemoteKind::Segment, Some("aac")) => "audio/aac",
        (RemoteKind::Segment, Some("vtt")) => "text/vtt",
        _ => "application/octet-stream",
    };
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        .unwrap_or(fallback);
    if mime.eq_ignore_ascii_case("application/octet-stream")
        || mime.eq_ignore_ascii_case("binary/octet-stream")
    {
        return Ok(HeaderValue::from_static(fallback));
    }
    let media = mime.to_ascii_lowercase();
    if ["video/", "audio/"]
        .iter()
        .any(|prefix| media.starts_with(prefix))
        || matches!(
            media.as_str(),
            "application/mp4" | "application/ogg" | "application/mpegts"
        )
        || (resource.kind == RemoteKind::Segment && media == "text/vtt")
    {
        return HeaderValue::from_str(mime).map_err(|_| BAD_SOURCE);
    }
    Err(BAD_SOURCE)
}

async fn limited_body(mut response: reqwest::Response, maximum: usize) -> StreamResult<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > maximum as u64)
    {
        return Err(TOO_LARGE);
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(stream_network_error)? {
        if chunk.len() > maximum - data.len() {
            return Err(TOO_LARGE);
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

fn stream_network_error(error: reqwest::Error) -> StreamError {
    if error.is_timeout() {
        (StatusCode::GATEWAY_TIMEOUT, "片源连接或读取超时")
    } else {
        BAD_SOURCE
    }
}

fn register_resource(
    registry: &mut Resources,
    base: &Url,
    reference: &str,
    kind: RemoteKind,
    session_id: &str,
) -> StreamResult<String> {
    if reference.is_empty() || reference.len() > MAX_URL_BYTES || reference.contains("{$") {
        return Err(INVALID_MANIFEST);
    }
    let mut url = base.join(reference).map_err(|_| INVALID_MANIFEST)?;
    url.set_fragment(None);
    if !valid_media_url(&url) {
        return Err((StatusCode::FORBIDDEN, "HLS 列表包含非公开的 HTTPS 地址"));
    }
    let index = registry.register(RemoteResource { url, kind })?;
    Ok(format!("/{session_id}/r/{index}/{}", kind.path()))
}

fn uri_attribute(line: &str) -> StreamResult<Option<(usize, usize)>> {
    let Some((tag, attributes)) = line.split_once(':') else {
        return Ok(None);
    };
    let mut field_start = tag.len() + 1;
    let mut quoted = false;
    let mut found = None;
    for (offset, character) in attributes.char_indices().chain([(attributes.len(), ',')]) {
        if character == '"' {
            quoted = !quoted;
        }
        if character != ',' || quoted {
            continue;
        }
        let field_end = tag.len() + 1 + offset;
        let raw = &line[field_start..field_end];
        let value = raw.trim();
        if let Some(uri) = value.strip_prefix("URI=") {
            if found.is_some() || !uri.starts_with('"') || !uri.ends_with('"') || uri.len() < 2 {
                return Err(INVALID_MANIFEST);
            }
            let start = field_start + (raw.len() - raw.trim_start().len()) + "URI=\"".len();
            found = Some((start, start + uri.len() - 2));
        }
        field_start = field_end + 1;
    }
    if quoted {
        return Err(INVALID_MANIFEST);
    }
    Ok(found)
}

fn rewrite_playlist(
    bytes: &[u8],
    base: &Url,
    registry: &mut Resources,
    session_id: &str,
) -> StreamResult<Vec<u8>> {
    let manifest = std::str::from_utf8(bytes)
        .map_err(|_| INVALID_MANIFEST)?
        .trim_start_matches('\u{feff}');
    if manifest.lines().next() != Some("#EXTM3U") {
        return Err(INVALID_MANIFEST);
    }
    let mut output = String::with_capacity(bytes.len());
    let mut next_is_playlist = false;
    for raw in manifest.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if !line.starts_with('#') {
            let kind = if next_is_playlist {
                RemoteKind::Playlist
            } else {
                RemoteKind::Segment
            };
            next_is_playlist = false;
            output.push_str(&register_resource(registry, base, line, kind, session_id)?);
        } else {
            let tag = line.split_once(':').map_or(line, |(tag, _)| tag);
            let kind = match tag {
                "#EXT-X-STREAM-INF" => {
                    next_is_playlist = true;
                    None
                }
                "#EXT-X-MEDIA" | "#EXT-X-I-FRAME-STREAM-INF" => Some(RemoteKind::Playlist),
                "#EXT-X-MAP" => Some(RemoteKind::Segment),
                "#EXT-X-KEY" if line == "#EXT-X-KEY:METHOD=NONE" => None,
                "#EXT-X-KEY" | "#EXT-X-SESSION-KEY" => {
                    return Err((StatusCode::UNSUPPORTED_MEDIA_TYPE, "此 HLS 片源使用了加密"));
                }
                "#EXT-X-DEFINE" => {
                    return Err((
                        StatusCode::UNSUPPORTED_MEDIA_TYPE,
                        "此 HLS 片源使用了 URL 变量",
                    ));
                }
                // The player uses ordinary playlists, so leave optional LL-HLS,
                // content steering and artwork out of the proxied manifest.
                "#EXT-X-PART"
                | "#EXT-X-PART-INF"
                | "#EXT-X-PRELOAD-HINT"
                | "#EXT-X-RENDITION-REPORT"
                | "#EXT-X-SERVER-CONTROL"
                | "#EXT-X-CONTENT-STEERING"
                | "#EXT-X-SESSION-DATA"
                | "#EXT-X-IMAGE-STREAM-INF" => continue,
                _ => None,
            };
            if let Some((start, end)) = kind.map(|_| uri_attribute(line)).transpose()?.flatten() {
                output.push_str(&line[..start]);
                output.push_str(&register_resource(
                    registry,
                    base,
                    &line[start..end],
                    kind.unwrap(),
                    session_id,
                )?);
                output.push_str(&line[end..]);
            } else {
                output.push_str(line);
            }
        }
        output.push('\n');
        if output.len() > MAX_PLAYLIST_BYTES * 2 {
            return Err(TOO_LARGE);
        }
    }
    if next_is_playlist {
        return Err(INVALID_MANIFEST);
    }
    Ok(output.into_bytes())
}

fn response(status: StatusCode, bytes: Vec<u8>) -> Response<Vec<u8>> {
    let mut result = Response::new(bytes);
    *result.status_mut() = status;
    result
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    result.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    result
}

fn error_response((status, message): StreamError, head: bool) -> Response<Vec<u8>> {
    let mut result = response(
        status,
        if head {
            Vec::new()
        } else {
            message.as_bytes().to_vec()
        },
    );
    result.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    result
}

fn with_origin(mut reply: Response<Vec<u8>>, origin: Option<HeaderValue>) -> Response<Vec<u8>> {
    if let Some(origin) = origin {
        let headers = reply.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, HEAD"),
        );
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("Range"),
        );
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("Accept-Ranges, Content-Range"),
        );
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    }
    reply
}

fn allowed_origin(value: &HeaderValue) -> bool {
    value.to_str().is_ok_and(|origin| {
        matches!(
            origin,
            "http://tauri.localhost"
                | "https://tauri.localhost"
                | "tauri://localhost"
                | "http://127.0.0.1:1420"
                | "http://localhost:1420"
        )
    })
}

async fn serve(
    session: &OnlineSession,
    session_id: &str,
    resource: RemoteResource,
    head: bool,
    range: Option<&HeaderValue>,
) -> StreamResult<Response<Vec<u8>>> {
    let _permit = IN_FLIGHT.acquire().await.map_err(|_| BUSY)?;
    let clip = resource.kind == RemoteKind::Video;
    let limit = if clip {
        // This source uses a rate-limited redirect. Smaller reads let WebView
        // buffer incrementally without waiting for a whole 2 MiB response.
        if resource.url.host_str() == Some("mao6.jxdunrui.top") {
            MAX_SEVEN_COLOR_VIDEO_READ
        } else {
            MAX_VIDEO_READ
        }
    } else {
        MAX_SEGMENT_BYTES
    };
    let byte_range = if resource.kind == RemoteKind::Playlist {
        // Some native players open a manifest with a whole-document range.
        if range.is_some_and(|value| value != "bytes=0-") {
            return Err(BAD_RANGE);
        }
        None
    } else if let Some(raw) = range {
        Some(Range::parse(
            raw.to_str().map_err(|_| BAD_RANGE)?,
            limit,
            clip,
        )?)
    } else if clip && !head {
        Some(Range::From(0, limit - 1))
    } else {
        None
    };
    let mut request = client()?.request(
        if head && resource.kind != RemoteKind::Playlist {
            Method::HEAD
        } else {
            Method::GET
        },
        resource.url.clone(),
    );
    if let Some(range) = byte_range {
        request = request.header(header::RANGE, range.request_value());
    }
    let upstream = request.send().await.map_err(stream_network_error)?;
    let status = upstream.status();
    if status == StatusCode::RANGE_NOT_SATISFIABLE {
        let mut reply = error_response(BAD_RANGE, head);
        if let Some(value) = upstream.headers().get(header::CONTENT_RANGE) {
            if value
                .to_str()
                .ok()
                .and_then(|value| value.strip_prefix("bytes */"))
                .and_then(|length| length.parse::<u64>().ok())
                .is_some()
            {
                reply
                    .headers_mut()
                    .insert(header::CONTENT_RANGE, value.clone());
            }
        }
        return Ok(reply);
    }
    if !matches!(status, StatusCode::OK | StatusCode::PARTIAL_CONTENT)
        || upstream
            .headers()
            .get(header::CONTENT_ENCODING)
            .is_some_and(|value| value != "identity")
    {
        return Err(BAD_SOURCE);
    }
    if resource.kind == RemoteKind::Playlist {
        if status != StatusCode::OK {
            return Err(BAD_SOURCE);
        }
        let base = upstream.url().clone();
        let bytes = limited_body(upstream, MAX_PLAYLIST_BYTES).await?;
        let manifest = {
            let mut resources = session.items.lock().map_err(|_| BUSY)?;
            let previous_len = resources.entries.len();
            let result = rewrite_playlist(&bytes, &base, &mut resources, session_id);
            if result.is_err() {
                resources.truncate(previous_len);
            }
            result
        }?;
        let size = manifest.len();
        let mut reply = response(status, if head { Vec::new() } else { manifest });
        reply.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static(PLAYLIST_TYPE),
        );
        reply
            .headers_mut()
            .insert(header::CONTENT_LENGTH, size.into());
        return Ok(reply);
    }
    let media_type = media_content_type(upstream.headers(), &resource)?;
    let content_range = upstream.headers().get(header::CONTENT_RANGE).cloned();
    let length = upstream
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    let expected = if status == StatusCode::PARTIAL_CONTENT {
        let (first, last, total) = content_range
            .as_ref()
            .and_then(|value| value.to_str().ok())
            .and_then(served_range)
            .ok_or(BAD_SOURCE)?;
        if !byte_range.is_some_and(|range| range.accepts(first, last, total, clip)) {
            return Err(BAD_SOURCE);
        }
        let expected = last - first + 1;
        if expected > limit || length.is_some_and(|length| length != expected) {
            return Err(BAD_SOURCE);
        }
        Some(expected)
    } else {
        if byte_range.is_some_and(|range| !clip || !matches!(range, Range::From(0, _))) {
            return Err((StatusCode::BAD_GATEWAY, "片源不支持按位置读取"));
        }
        length
    };
    let bytes = if head {
        Vec::new()
    } else {
        let bytes = limited_body(upstream, limit as usize).await?;
        if bytes.is_empty() || expected.is_some_and(|size| size != bytes.len() as u64) {
            return Err(BAD_SOURCE);
        }
        bytes
    };
    let response_length = if head {
        expected
    } else {
        Some(bytes.len() as u64)
    };
    let mut reply = response(status, bytes);
    let headers = reply.headers_mut();
    headers.insert(header::CONTENT_TYPE, media_type);
    if let Some(length) = response_length {
        headers.insert(header::CONTENT_LENGTH, length.into());
    }
    if status == StatusCode::PARTIAL_CONTENT {
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        if let Some(value) = content_range {
            headers.insert(header::CONTENT_RANGE, value);
        }
    }
    Ok(reply)
}

async fn protocol_response(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let origin = request.headers().get(header::ORIGIN).cloned();
    let head = request.method() == Method::HEAD;
    if origin.as_ref().is_some_and(|value| !allowed_origin(value)) {
        return error_response((StatusCode::FORBIDDEN, "播放来源无效"), head);
    }
    let result = protocol_resource(&request, head)
        .await
        .unwrap_or_else(|error| error_response(error, head));
    with_origin(result, origin)
}

async fn protocol_resource(
    request: &Request<Vec<u8>>,
    head: bool,
) -> StreamResult<Response<Vec<u8>>> {
    let preflight = request.method() == Method::OPTIONS;
    if !head && !preflight && request.method() != Method::GET {
        return Err((StatusCode::METHOD_NOT_ALLOWED, "仅支持媒体读取"));
    }
    if request.uri().query().is_some() {
        return Err(EXPIRED);
    }
    let (session_id, path) = request
        .uri()
        .path()
        .trim_start_matches('/')
        .split_once('/')
        .ok_or(EXPIRED)?;
    if session_id.len() != 32 || !session_id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(EXPIRED);
    }
    let session = sessions()
        .lock()
        .map_err(|_| BUSY)?
        .get(session_id)
        .cloned()
        .ok_or(EXPIRED)?;
    let remote = if path == session.root.kind.path() {
        session.root.clone()
    } else {
        let (index, path) = path
            .strip_prefix("r/")
            .and_then(|value| value.split_once('/'))
            .ok_or(EXPIRED)?;
        if index.is_empty() || !index.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(EXPIRED);
        }
        let index = index.parse::<usize>().map_err(|_| EXPIRED)?;
        let resource = session
            .items
            .lock()
            .map_err(|_| BUSY)?
            .entries
            .get(index)
            .cloned()
            .ok_or(EXPIRED)?;
        if path != resource.kind.path() {
            return Err(EXPIRED);
        }
        resource
    };
    if preflight {
        return Ok(response(StatusCode::NO_CONTENT, Vec::new()));
    }
    let mut cancelled = session.cancelled.subscribe();
    tokio::select! {
        biased;
        _ = cancelled.wait_for(|closed| *closed) => Err(EXPIRED),
        result = serve(&session, session_id, remote, head, request.headers().get(header::RANGE)) => {
            if *session.cancelled.borrow() { Err(EXPIRED) } else { result }
        }
    }
}

pub fn respond_online_stream_protocol(
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    tauri::async_runtime::spawn(async move { responder.respond(protocol_response(request).await) });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn benchmark_aliases_only_resolve_to_public_dns_answers() {
        for address in ["198.18.3.122", "2001:2::324"] {
            let ip = address.parse().unwrap();
            assert!(benchmark_address(ip));
            assert!(!public_ip(ip));
        }
        assert!(!benchmark_address("192.168.1.1".parse().unwrap()));
        let reply = br#"{"Status":0,"Answer":[{"type":5,"data":"cache.example.net."},{"type":1,"data":"104.18.22.19"},{"type":1,"data":"198.18.3.122"},{"type":28,"data":"2606:4700::1111"},{"type":28,"data":"::1"}]}"#;
        assert_eq!(
            verified_dns_addresses(reply, 1),
            ["104.18.22.19:0".parse::<SocketAddr>().unwrap()]
        );
        assert_eq!(
            verified_dns_addresses(reply, 28),
            ["[2606:4700::1111]:0".parse::<SocketAddr>().unwrap()]
        );
        assert!(verified_dns_addresses(br#"{"Status":3}"#, 1).is_empty());
    }

    #[test]
    fn direct_video_ranges_are_bounded_and_keep_the_requested_offset() {
        let range = Range::parse("bytes=7340032-", MAX_VIDEO_READ, true).unwrap();
        assert_eq!(range.request_value(), "bytes=7340032-9437183");
        assert!(range.accepts(7340032, 8388607, 10000000, true));
        assert!(!range.accepts(0, 8388607, 10000000, true));
        assert!(!range.accepts(7340032, 9437184, 10000000, true));
        let tail = Range::parse("bytes=-500", MAX_VIDEO_READ, true).unwrap();
        assert!(tail.accepts(500, 999, 1000, true));
        assert!(!tail.accepts(501, 999, 1000, true));
        assert_eq!(served_range("bytes 500-999/1000"), Some((500, 999, 1000)));
        assert_eq!(served_range("bytes 500-1000/1000"), None);
        assert_eq!(Range::parse("bytes=0-1,3-4", 32, true), Err(BAD_RANGE));
        assert_eq!(Range::parse("bytes=3-2", 32, true), Err(BAD_RANGE));
        assert_eq!(Range::parse("bytes=0-32", 32, false), Err(BAD_RANGE));
    }

    #[test]
    fn master_and_media_playlists_share_scoped_relative_resources() {
        let master = b"#EXTM3U\r\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"cc,zh\",URI=\"text/zh.m3u8\"\r\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\r\n1080/index.m3u8?tag=public\r\n";
        let base = Url::parse("https://video.example.org/ep/master.m3u8").unwrap();
        let mut registry = Resources::default();
        let parsed = rewrite_playlist(master, &base, &mut registry, "player").unwrap();
        let parsed = std::str::from_utf8(&parsed).unwrap();
        assert!(parsed.contains("GROUP-ID=\"cc,zh\",URI=\"/player/r/0/index.m3u8\""));
        assert!(parsed.contains("#EXT-X-STREAM-INF:BANDWIDTH=1200000\n/player/r/1/index.m3u8"));
        assert_eq!(
            registry.entries[1].url.as_str(),
            "https://video.example.org/ep/1080/index.m3u8?tag=public"
        );

        let child = b"#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\",BYTERANGE=\"128@0\"\n#EXTINF:4.0,\n#EXT-X-BYTERANGE:1024@128\nchunks.mp4\n#EXTINF:4.0,\n#EXT-X-BYTERANGE:1024\nchunks.mp4\n#EXT-X-ENDLIST\n";
        let child_base = registry.entries[1].url.clone();
        let parsed = rewrite_playlist(child, &child_base, &mut registry, "player").unwrap();
        let parsed = std::str::from_utf8(&parsed).unwrap();
        assert!(parsed.contains("URI=\"/player/r/2/media\",BYTERANGE=\"128@0\""));
        assert!(parsed.contains("#EXT-X-BYTERANGE:1024@128\n/player/r/3/media"));
        assert_eq!(parsed.matches("/player/r/3/media").count(), 2);
        assert_eq!(registry.entries.len(), 4);
        assert_eq!(
            registry.entries[3].url.as_str(),
            "https://video.example.org/ep/1080/chunks.mp4"
        );
    }

    #[test]
    fn stream_sources_require_public_https_addresses() {
        for address in [
            "http://example.org/a.mp4",
            "https://localhost/a.mp4",
            "https://lan.home.arpa/a.mp4",
            "https://10.0.0.1/a.mp4",
            "https://[::1]/a.mp4",
            "https://example.org:9443/a.mp4",
            "https://user@example.org/a.mp4",
        ] {
            assert!(media_url(address).is_none(), "{address}");
        }
        for address in ["8.8.8.8", "2606:4700:4700::1111"] {
            assert!(public_ip(address.parse().unwrap()));
        }
        for address in [
            "169.254.1.1",
            "100.64.0.1",
            "198.18.0.1",
            "::ffff:192.168.0.1",
            "2001:db8::1",
            "fd00::1",
        ] {
            assert!(!public_ip(address.parse().unwrap()));
        }
        let base = Url::parse("https://video.example.org/master.m3u8").unwrap();
        let mut registry = Resources::default();
        let invalid = b"#EXTM3U\n#EXTINF:4,\nhttp://example.org/a.ts\n";
        assert_eq!(
            rewrite_playlist(invalid, &base, &mut registry, "player")
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        let encrypted = b"#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key\"\n";
        assert_eq!(
            rewrite_playlist(encrypted, &base, &mut registry, "player")
                .unwrap_err()
                .0,
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );
        assert!(registry.entries.is_empty());
    }

    #[tokio::test]
    #[ignore = "requires two public demonstration media sources"]
    async fn public_demo_media_flows_through_the_native_transport() {
        async fn get(path: &str, range: Option<&str>) -> Response<Vec<u8>> {
            let url = format!("http://acgn-stream.localhost{path}");
            let mut request = Request::builder()
                .uri(url)
                .header(header::ORIGIN, "http://tauri.localhost");
            if let Some(value) = range {
                request = request.header(header::RANGE, value);
            }
            protocol_response(request.body(vec![]).unwrap()).await
        }

        fn child(response: &Response<Vec<u8>>) -> &str {
            assert_eq!(response.status(), StatusCode::OK);
            std::str::from_utf8(response.body())
                .unwrap()
                .lines()
                .find(|line| line.starts_with('/'))
                .unwrap()
        }

        let hls = prepare_online_stream(
            "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8".into(),
            OnlineStreamKind::Hls,
        )
        .unwrap();
        let root = get(
            &format!("/{}/{}", hls.session_id, hls.path),
            Some("bytes=0-"),
        )
        .await;
        let playlist = get(child(&root), None).await;
        let segment = get(child(&playlist), None).await;
        assert_eq!(segment.status(), StatusCode::OK);
        assert!(!segment.body().is_empty());
        close_online_stream(hls.session_id).unwrap();

        let video = prepare_online_stream(
            "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4".into(),
            OnlineStreamKind::File,
        )
        .unwrap();
        let seek = get(
            &format!("/{}/{}", video.session_id, video.path),
            Some("bytes=4096-8191"),
        )
        .await;
        assert_eq!(seek.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(seek.body().len(), 4096);
        assert!(seek.headers()[header::CONTENT_RANGE]
            .to_str()
            .unwrap()
            .starts_with("bytes 4096-8191/"));
        close_online_stream(video.session_id).unwrap();
    }

    #[tokio::test]
    async fn scheme_routes_require_a_live_session_and_an_app_origin() {
        let prepared = prepare_online_stream(
            "https://video.example.org/ep.mp4".into(),
            OnlineStreamKind::File,
        )
        .unwrap();
        let session = sessions()
            .lock()
            .unwrap()
            .get(&prepared.session_id)
            .cloned()
            .unwrap();
        let mut closed = session.cancelled.subscribe();
        let url = format!(
            "http://acgn-stream.localhost/{}/{}",
            prepared.session_id, prepared.path
        );
        let req = |address: &str, method: Method, origin: &str| {
            Request::builder()
                .uri(address)
                .method(method)
                .header(header::ORIGIN, origin)
                .body(vec![])
                .unwrap()
        };
        let origin = "http://tauri.localhost";
        let access = protocol_response(req(&url, Method::OPTIONS, origin)).await;
        assert_eq!(access.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            access
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            origin
        );
        let outside = protocol_response(req(&url, Method::OPTIONS, "https://example.org")).await;
        assert_eq!(outside.status(), StatusCode::FORBIDDEN);
        assert!(!outside
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
        let unregistered = format!(
            "http://acgn-stream.localhost/{}/r/2/media",
            prepared.session_id
        );
        assert_eq!(
            protocol_response(req(&unregistered, Method::OPTIONS, origin))
                .await
                .status(),
            StatusCode::GONE
        );
        close_online_stream(prepared.session_id).unwrap();
        assert!(*closed.wait_for(|closed| *closed).await.unwrap());
        assert_eq!(
            protocol_response(req(&url, Method::GET, origin))
                .await
                .status(),
            StatusCode::GONE
        );
    }
}
