//! A short-lived, opt-in transfer for one open comic. No filesystem paths
//! or viewer session identifiers are accepted over the network.
use super::{sessions, Content, OpenMedia, Session};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

static TRANSFER: AtomicU64 = AtomicU64::new(0);
const TTL: Duration = Duration::from_secs(600);

#[tauri::command]
pub fn comic_lan_address() -> Option<String> {
    // A UDP connect only selects the outgoing interface. No data is sent.
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 168, 1, 1), 80)).ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if ip.is_private() => Some(ip.to_string()),
        _ => None,
    }
}

#[derive(serde::Serialize)]
pub struct Link {
    id: u64,
    url: String,
}

#[tauri::command]
pub fn stop_comic_transfer(id: u64) {
    let _ = TRANSFER.compare_exchange(id, id.wrapping_add(1), Ordering::AcqRel, Ordering::Acquire);
}

#[tauri::command]
pub fn start_comic_transfer(session_id: String, address: String) -> Result<Link, String> {
    if !cfg!(any(windows, target_os = "android")) {
        return Err("当前平台不支持局域网传书".into());
    }
    let ip = address
        .parse::<Ipv4Addr>()
        .map_err(|_| "请输入本机局域网 IPv4 地址")?;
    if !ip.is_private() {
        return Err("仅可选择本机私有局域网地址".into());
    }
    let session = sessions()
        .lock()
        .map_err(|_| "无法核对会话")?
        .get(&session_id)
        .cloned()
        .ok_or("请重新打开这本漫画")?;
    let source = {
        let media = session.media.lock().map_err(|_| "漫画暂时不可用")?;
        if !matches!(media.content, Content::Comic(_)) {
            return Err("仅可发送当前打开的漫画".into());
        }
        media.source.validate_unchanged()?;
        let source = OpenMedia::open(
            media.source.requested_path.clone(),
            media.source.allowed_root.clone(),
        )?;
        if source.snapshot != media.source.snapshot || source.selected != media.source.selected {
            return Err("文件已改变，请重新打开".into());
        }
        source
    };
    let listener =
        TcpListener::bind((ip, 0)).map_err(|_| "无法使用此地址，请核对本机 IPv4 地址")?;
    listener.set_nonblocking(true).map_err(|_| "无法启动传书")?;
    let addr = listener.local_addr().map_err(|_| "无法读取本地地址")?;
    let mut nonce = [0u8; 24];
    getrandom::fill(&mut nonce).map_err(|_| "无法生成临时链接")?;
    let token: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
    let path = format!("/{token}/comic.cbz");
    let url = format!("http://{addr}{path}");
    let id = TRANSFER.fetch_add(1, Ordering::AcqRel) + 1;
    std::thread::Builder::new()
        .name("comic-transfer".into())
        .spawn(move || serve(listener, source, session, id, &path))
        .map_err(|_| "传书服务启动失败")?;
    Ok(Link { id, url })
}

fn serve(listener: TcpListener, mut source: OpenMedia, session: Arc<Session>, id: u64, path: &str) {
    let start = Instant::now();
    let active = || {
        start.elapsed() < TTL
            && TRANSFER.load(Ordering::Acquire) == id
            && session.active.load(Ordering::Acquire)
    };
    while active() {
        match listener.accept() {
            Ok((socket, peer)) if matches!(peer.ip(), std::net::IpAddr::V4(ip) if ip.is_private()) =>
            {
                if source.validate_unchanged().is_err() {
                    break;
                }
                let _ = send(socket, path, &mut source.file, source.snapshot.size, active);
            }
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100))
            }
            Err(_) => break,
        }
    }
}

fn send(
    mut stream: TcpStream,
    path: &str,
    file: &mut std::fs::File,
    size: u64,
    active: impl Fn() -> bool,
) -> io::Result<()> {
    use std::io::Seek;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut request = [0u8; 8192];
    let mut off = 0;
    let start = Instant::now();
    while active() && off < request.len() && start.elapsed() < Duration::from_secs(4) {
        let n = stream.read(&mut request[off..])?;
        if n == 0 {
            return Ok(());
        }
        off += n;
        if request[..off].windows(4).any(|s| s == b"\r\n\r\n") {
            break;
        }
    }
    if !active() {
        return Ok(());
    }
    let bytes = &request[..off];
    let first = bytes.split(|c| *c == b'\r').next().unwrap_or_default();
    let valid = |method: &str| {
        ["1.0", "1.1"]
            .iter()
            .any(|version| first == format!("{method} {path} HTTP/{version}").as_bytes())
    };
    if !bytes.windows(4).any(|s| s == b"\r\n\r\n") || !(valid("GET") || valid("HEAD")) {
        return stream.write_all(
            b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
    }
    write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.comicbook+zip\r\nContent-Disposition: attachment; filename=\"comic.cbz\"\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n")?;
    if valid("HEAD") {
        return Ok(());
    }
    file.rewind()?;
    let mut buffer = [0u8; 65536];
    let mut reader = file.take(size);
    while active() {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        stream.write_all(&buffer[..n])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transfer_rejects_public_interfaces() {
        for ip in ["127.0.0.1", "0.0.0.0", "8.8.8.8", "::"] {
            assert!(start_comic_transfer("invalid".into(), ip.into()).is_err());
        }
    }
    #[test]
    fn only_the_exact_link_can_fetch_the_selected_bytes() {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let bytes = std::fs::read(&file).unwrap();
        for (method, path, code) in [
            ("GET", "/", "404"),
            ("GET", "/secret/other", "404"),
            ("POST", "/secret", "404"),
            ("HEAD", "/secret", "200"),
            ("GET", "/secret", "200"),
        ] {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (server, _) = listener.accept().unwrap();
            write!(
                client,
                "{method} {path} HTTP/1.1\r\nHost: localhost\r\n\r\n"
            )
            .unwrap();
            let mut handle = std::fs::File::open(&file).unwrap();
            send(server, "/secret", &mut handle, bytes.len() as u64, || true).unwrap();
            let mut response = Vec::new();
            client.read_to_end(&mut response).unwrap();
            assert!(response.starts_with(format!("HTTP/1.1 {code}").as_bytes()));
            assert_eq!(response.ends_with(&bytes), method == "GET" && code == "200");
        }
    }
}
