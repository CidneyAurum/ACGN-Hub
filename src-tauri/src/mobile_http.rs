//! Foreground HTTP downloads for Android. Records and partial files stay in the
//! app's private Files area; an interrupted process is restored as paused.
use crate::{network, safe_fs};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

const MAX_BYTES: u64 = 64 * 1024 * 1024 * 1024;
const MAX_ACTIVE: usize = 3;
const MAX_RECORD_BYTES: usize = 256 * 1024;
const AUTO_RETRIES: usize = 2;
const MAX_RETRY_AFTER_SECONDS: u64 = 15;
static NONCE: AtomicU64 = AtomicU64::new(0);
static TASKS: OnceLock<Mutex<HashMap<String, Arc<Task>>>> = OnceLock::new();
static DOWNLOAD_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn download_client() -> Result<reqwest::Client, String> {
    if let Some(client) = DOWNLOAD_CLIENT.get() {
        return Ok(client.clone());
    }
    // Keep the file-transfer pool separate from the metadata client: API
    // requests have a short total timeout, while a healthy large download can
    // take hours. Clones share this pool and retain platform proxy/DNS settings.
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .redirect(network::redirect_policy())
        // Range coordinates refer to transferred bytes, never decompressed data.
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
        .referer(false)
        .user_agent(network::USER_AGENT)
        .build()
        .map_err(|error| format!("创建下载客户端失败：{error}"))?;
    let _ = DOWNLOAD_CLIENT.set(client);
    // A simultaneous caller may have initialized it first. Always return the
    // installed client so even the first concurrent tasks use the same pool.
    Ok(DOWNLOAD_CLIENT
        .get()
        .expect("download client was initialized")
        .clone())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    engine_task_id: String,
    filename: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    directory: Option<String>,
    state: String,
    total_bytes: u64,
    completed_bytes: u64,
    speed_bytes_per_second: u64,
    files: Vec<String>,
    stage: String,
    connections: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    version: u8,
    id: String,
    url: String,
    directory: String,
    filename: String,
    headers: HashMap<String, String>,
    speed_limit: u64,
    etag: Option<String>,
    last_modified: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    effective_object_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    effective_url_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    r2_object_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    replacement_pending: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    publication_identity: Option<PublicationIdentity>,
    status: Status,
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn checked_replacement_url(value: &str) -> Result<reqwest::Url, String> {
    if value.len() > 16_384 {
        return Err("刷新后的下载地址过长".into());
    }
    let url = reqwest::Url::parse(value).map_err(|_| "刷新后的下载地址无效")?;
    if url.scheme() != "https" || url.fragment().is_some() {
        return Err("刷新后的下载地址必须是有效的公共 HTTPS 地址".into());
    }
    network::public_url(&url).map_err(|_| "刷新后的下载地址必须是有效的公共 HTTPS 地址")?;
    Ok(url)
}

fn object_url(url: &reqwest::Url) -> String {
    let mut result = url.clone();
    result.set_query(None);
    result.set_fragment(None);
    result.into()
}

fn effective_url_sha256(url: &reqwest::Url) -> String {
    let mut url = url.clone();
    url.set_fragment(None);
    format!("{:x}", Sha256::digest(url.as_str().as_bytes()))
}

// R2 SigV4 URLs can renew their credentials for the same object. Preserve
// the path and every other raw query field, including version selectors.
fn r2_object_sha256(url: &reqwest::Url) -> Option<String> {
    if url.scheme() != "https" || !url.host_str()?.ends_with(".r2.cloudflarestorage.com") {
        return None;
    }
    let query = url.query()?;
    if !query.split('&').any(|field| field == "X-Amz-Algorithm=AWS4-HMAC-SHA256")
        || !query.split('&').any(|field| field.starts_with("X-Amz-Signature="))
    {
        return None;
    }
    let content_fields: Vec<_> = query.split('&').filter(|field| {
        let name = field.split('=').next().unwrap_or("");
        !matches!(name, "X-Amz-Credential" | "X-Amz-Date" | "X-Amz-Expires" | "X-Amz-Security-Token" | "X-Amz-Signature")
    }).collect();
    let mut identity = url.clone();
    identity.set_query(Some(&content_fields.join("&")));
    Some(effective_url_sha256(&identity))
}

fn same_resume_object(record: &Record, actual: &reqwest::Url) -> bool {
    if record.effective_url_sha256.as_deref() == Some(effective_url_sha256(actual).as_str()) {
        return true;
    }
    record.replacement_pending && record.r2_object_sha256.as_ref().is_some_and(|expected| {
        r2_object_sha256(actual).as_ref() == Some(expected)
    })
}

fn strong_etag(value: Option<&str>) -> Option<&str> {
    value.filter(|value| {
        value.len() >= 2
            && value.starts_with('"')
            && value.ends_with('"')
            && value.as_bytes()[1..value.len() - 1]
                .iter()
                .all(|byte| *byte == 0x21 || (0x23..=0x7e).contains(byte) || *byte >= 0x80)
    })
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PublicationIdentity {
    device: u64,
    inode: u64,
    size: u64,
}

struct Task {
    root: PathBuf,
    record: Mutex<Record>,
    // 0: running, 1: pause requested, 2: cancel requested.
    control: AtomicU8,
    running: AtomicBool,
    changed: tokio::sync::Notify,
}

fn registry() -> &'static Mutex<HashMap<String, Arc<Task>>> {
    TASKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn private_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if !cfg!(mobile) {
        return Err("原生前台 HTTP 引擎用于安卓端，Windows 请使用内置下载引擎".into());
    }
    let root = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("files")
        .join("Files");
    let physical = safe_fs::create_canonical_dir(&root, None)?;
    if let Err(error) = fs::create_dir(physical.join(".http-tasks")) {
        if error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(format!("创建下载控制目录失败：{error}"));
        }
    }
    control_root(&root)?;
    // Keep the native-declared spelling too: /data/user/0 can alias /data/data.
    // destination() accepts only this trusted root or its canonical spelling.
    Ok(root)
}

fn valid_id(id: &str) -> Result<(), String> {
    if id.len() != 64 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("安卓下载任务编号无效".into());
    }
    Ok(())
}

fn valid_filename(name: &str) -> Result<(), String> {
    if name.trim().is_empty()
        || name.len() > 220
        || matches!(name, "." | "..")
        || name.chars().any(|value| {
            value.is_control()
                || matches!(value, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        || name.starts_with('.')
        || name.ends_with([' ', '.'])
    {
        return Err("下载文件名无效，请使用不含目录分隔符的文件名".into());
    }
    Ok(())
}

fn destination(root: &Path, record: &Record) -> Result<PathBuf, String> {
    valid_filename(&record.filename)?;
    let directory =
        crate::mobile_files::checked_private_path(root, &record.directory, "安卓下载目录", true)?;
    let root = fs::canonicalize(root).map_err(|error| error.to_string())?;
    let ancestor = safe_fs::canonical_existing_ancestor(&directory)?;
    if !safe_fs::is_path_within(&root, &ancestor) {
        return Err("下载目录越出应用私有目录".into());
    }
    fs::create_dir_all(&directory).map_err(|error| format!("创建下载目录失败：{error}"))?;
    let directory = fs::canonicalize(directory).map_err(|error| error.to_string())?;
    if !safe_fs::is_path_within(&root, &directory) {
        return Err("下载目录越出应用私有目录".into());
    }
    Ok(directory.join(&record.filename))
}

fn normalize_record_destination(root: &Path, record: &mut Record) -> Result<PathBuf, String> {
    let target = destination(root, record)?;
    record.directory = target
        .parent()
        .ok_or("下载文件缺少父目录")?
        .to_string_lossy()
        .into_owned();
    record.status.directory = Some(record.directory.clone());
    Ok(target)
}

// Keep the declared root for interpreting old records, but access internal
// files via its physical spelling. A link below that root is never trusted.
fn control_root(root: &Path) -> Result<PathBuf, String> {
    let physical = fs::canonicalize(root).map_err(|error| format!("校验下载根目录失败：{error}"))?;
    let metadata = fs::symlink_metadata(physical.join(".http-tasks"))
        .map_err(|error| format!("读取下载控制目录失败：{error}"))?;
    if !metadata.is_dir() || safe_fs::is_reparse(&metadata) {
        return Err("下载控制目录必须是普通目录".into());
    }
    Ok(physical)
}

fn record_path(root: &Path, id: &str) -> PathBuf {
    root.join(".http-tasks").join(format!("{id}.json"))
}
fn partial_path(root: &Path, id: &str) -> PathBuf {
    root.join(".http-tasks").join(format!("{id}.part"))
}

fn checked_partial(root: &Path, id: &str) -> Result<PathBuf, String> {
    Ok(partial_path(&control_root(root)?, id))
}

fn persist(root: &Path, record: &Record) -> Result<(), String> {
    persist_record_bytes(root, &record.id, &record_bytes(record)?)
}

fn record_bytes(record: &Record) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(record).map_err(|error| error.to_string())?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err("安卓下载记录超过 256 KiB".into());
    }
    Ok(bytes)
}

fn persist_record_bytes(root: &Path, id: &str, bytes: &[u8]) -> Result<(), String> {
    let root = control_root(root)?;
    let path = record_path(&root, id);
    if fs::symlink_metadata(&path)
        .is_ok_and(|metadata| !metadata.is_file() || safe_fs::is_reparse(&metadata))
    {
        return Err("下载控制文件不是普通文件".into());
    }
    let temporary = root.join(".http-tasks").join(format!(
        ".{}-{}-{}.tmp",
        id,
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        NONCE.fetch_add(1, Ordering::Relaxed)
    ));
    // Only a successfully created staging file belongs to this write.
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|error| format!("创建下载进度临时文件失败：{error}"))?;
    let result = (|| {
        file.write_all(bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        replace_record_file(&temporary, &path).map_err(|error| format!("保存下载进度失败：{error}"))
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

#[cfg(not(windows))]
fn replace_record_file(source: &Path, target: &Path) -> std::io::Result<()> {
    fs::rename(source, target)
}

#[cfg(windows)]
fn replace_record_file(source: &Path, target: &Path) -> std::io::Result<()> {
    replace_record_file_with_wait(source, target, std::thread::sleep)
}

#[cfg(windows)]
fn replace_record_file_with_wait(
    source: &Path,
    target: &Path,
    mut wait: impl FnMut(Duration),
) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    const ERROR_ACCESS_DENIED: i32 = 5;
    const ERROR_SHARING_VIOLATION: i32 = 32;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(source: *const u16, target: *const u16, flags: u32) -> i32;
    }
    let source_wide: Vec<_> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let target_wide: Vec<_> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let replace = || {
        if unsafe {
            MoveFileExW(
                source_wide.as_ptr(),
                target_wide.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } == 0 {
            Err(std::io::Error::last_os_error())
        } else {
            Ok(())
        }
    };
    // Sharing without FILE_SHARE_DELETE can surface as either Windows error.
    // Retry the same durable temporary file and bound the time under the task lock.
    for delay in [10, 20, 40, 80] {
        let error = match replace() {
            Ok(()) => return Ok(()),
            Err(error) => error,
        };
        if !matches!(error.raw_os_error(), Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION))
            || fs::symlink_metadata(target).is_ok_and(|metadata| {
                metadata.permissions().readonly() || !metadata.is_file() || safe_fs::is_reparse(&metadata)
            })
        {
            return Err(error);
        }
        wait(Duration::from_millis(delay));
    }
    replace()
}

fn same_published_file(part: &Path, target: &Path) -> Result<bool, String> {
    let left = fs::symlink_metadata(part).map_err(|error| error.to_string())?;
    let right = fs::symlink_metadata(target).map_err(|error| error.to_string())?;
    if !left.is_file()
        || !right.is_file()
        || safe_fs::is_reparse(&left)
        || safe_fs::is_reparse(&right)
        || left.len() != right.len()
    {
        return Ok(false);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Legacy hard-link publications may leave two names for one inode.
        return Ok(left.dev() == right.dev() && left.ino() == right.ino());
    }
    #[cfg(not(unix))]
    {
        let mut left = fs::File::open(part).map_err(|error| error.to_string())?;
        let mut right = fs::File::open(target).map_err(|error| error.to_string())?;
        let mut first = [0; 64 * 1024];
        let mut second = [0; 64 * 1024];
        loop {
            let count = left.read(&mut first).map_err(|error| error.to_string())?;
            right
                .read_exact(&mut second[..count])
                .map_err(|error| error.to_string())?;
            if first[..count] != second[..count] {
                return Ok(false);
            }
            if count == 0 {
                return Ok(true);
            }
        }
    }
}

#[cfg(target_os = "android")]
fn publication_identity(path: &Path) -> Result<PublicationIdentity, String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || safe_fs::is_reparse(&metadata) {
        return Err("发布文件不是普通文件".into());
    }
    Ok(PublicationIdentity {
        device: metadata.dev(),
        inode: metadata.ino(),
        size: metadata.len(),
    })
}

#[cfg(target_os = "android")]
fn matches_publication_identity(
    path: &Path,
    expected: &PublicationIdentity,
) -> Result<bool, String> {
    let found = publication_identity(path)?;
    Ok(found.device == expected.device
        && found.inode == expected.inode
        && found.size == expected.size)
}

/// Only a durable 'checking' record authorizes recovery of a published file.
/// A same-named user file is never accepted as this task's output.
fn recover_publication(root: &Path, record: &mut Record) -> Result<bool, String> {
    if record.status.state == "cancelled"
        || record.status.stage != "checking"
        || record.status.completed_bytes == 0
        || record.status.completed_bytes != record.status.total_bytes
    {
        return Ok(false);
    }
    let part = checked_partial(root, &record.id)?;
    let target = destination(root, record)?;
    #[cfg(target_os = "android")]
    if !part.exists() {
        // renameat2 consumes the staging name. The durable checking journal
        // identifies the exact inode, so a crash after rename remains recoverable.
        let Some(identity) = record.publication_identity.as_ref() else {
            return Ok(false);
        };
        if !target.exists() || !matches_publication_identity(&target, identity)? {
            return Err("发布恢复目标与下载临时文件身份不一致，未认定为完成".into());
        }
        finish_publication(root, record, &target)?;
        return Ok(true);
    }
    let metadata = match fs::symlink_metadata(&part) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.to_string()),
    };
    if !metadata.is_file()
        || safe_fs::is_reparse(&metadata)
        || metadata.len() != record.status.total_bytes
    {
        return Err("发布恢复时临时文件不完整，未认定为已完成".into());
    }
    if target.exists() {
        if !same_published_file(&part, &target)? {
            return Err("目标已被其他文件占用，未覆盖或认定为下载完成".into());
        }
    } else {
        safe_fs::publish_no_replace(&part, &target)
            .map_err(|error| format!("恢复发布文件失败：{error}"))?;
    }
    finish_publication(root, record, &target)?;
    let _ = fs::remove_file(part);
    Ok(true)
}

fn finish_publication(root: &Path, record: &mut Record, target: &Path) -> Result<(), String> {
    let mut completed = record.clone();
    completed.status.state = "completed".into();
    completed.status.stage = "completed".into();
    completed.status.files = vec![target.to_string_lossy().into_owned()];
    completed.status.directory = Some(record.directory.clone());
    completed.status.error = None;
    completed.status.speed_bytes_per_second = 0;
    completed.status.connections = 0;
    persist(root, &completed)?;
    *record = completed;
    Ok(())
}

fn cleanup_completed_partial(root: &Path, record: &Record) -> Result<bool, String> {
    if record.status.state != "completed" {
        return Ok(false);
    }
    let part = checked_partial(root, &record.id)?;
    if !part.exists() {
        return Ok(false);
    }
    let target = destination(root, record)?;
    if !target.exists() || !same_published_file(&part, &target)? {
        return Ok(false);
    }
    fs::remove_file(part).map_err(|error| error.to_string())?;
    Ok(true)
}

async fn until_stopped<F: std::future::Future>(task: &Task, work: F) -> Option<F::Output> {
    tokio::pin!(work);
    loop {
        if task.control.load(Ordering::Acquire) != 0 {
            return None;
        }
        tokio::select! {
            biased;
            _ = task.changed.notified() => {},
            value = &mut work => return Some(value),
        }
    }
}

fn headers(raw: Option<HashMap<String, String>>) -> Result<HashMap<String, String>, String> {
    let mut output = HashMap::new();
    for (name, value) in raw.unwrap_or_default() {
        let name = name.to_ascii_lowercase();
        if !matches!(name.as_str(), "accept" | "referer" | "user-agent") {
            return Err(format!("安卓下载不接受请求头：{name}"));
        }
        if value.len() > 4096 {
            return Err("下载请求头过长".into());
        }
        reqwest::header::HeaderValue::from_str(&value).map_err(|_| "下载请求头无效")?;
        if name == "referer" {
            network::public_url(&reqwest::Url::parse(&value).map_err(|_| "下载 Referer 无效")?)?;
        }
        output.insert(name, value);
    }
    Ok(output)
}

fn read_record(root: &Path, id: &str) -> Result<Record, String> {
    let root = control_root(root)?;
    let path = record_path(&root, id);
    let metadata = fs::symlink_metadata(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "没有找到安卓下载记录；请从资源页重新添加".to_string()
        } else {
            format!("读取安卓下载记录失败：{error}")
        }
    })?;
    if !metadata.is_file()
        || safe_fs::is_reparse(&metadata)
        || metadata.len() > MAX_RECORD_BYTES as u64
    {
        return Err("安卓下载记录无效".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    fs::File::open(path)
        .map_err(|error| error.to_string())?
        .take(MAX_RECORD_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err("安卓下载记录无效".into());
    }
    let record: Record = serde_json::from_slice(&bytes).map_err(|_| "安卓下载记录损坏")?;
    if record.version != 1 || record.id != id {
        return Err("安卓下载记录版本或编号不匹配".into());
    }
    Ok(record)
}

fn load(app: &tauri::AppHandle, id: &str) -> Result<Arc<Task>, String> {
    valid_id(id)?;
    // Serialize cold restoration and registration. No task record lock is
    // acquired here, so a later status cannot overwrite a freshly resumed job.
    let mut tasks = registry().lock().map_err(|_| "下载任务状态不可用")?;
    if let Some(task) = tasks.get(id) {
        return Ok(task.clone());
    }
    let root = private_root(app)?;
    let record = restore_record(&root, id)?;
    let control = if record.status.state == "cancelled" { 2 } else { 1 };
    let task = Arc::new(Task {
        root,
        record: Mutex::new(record),
        control: AtomicU8::new(control),
        running: AtomicBool::new(false),
        changed: tokio::sync::Notify::new(),
    });
    tasks.insert(id.to_string(), task.clone());
    Ok(task)
}

fn restore_record(root: &Path, id: &str) -> Result<Record, String> {
    let mut record = read_record(root, id)?;
    network::public_url(&reqwest::Url::parse(&record.url).map_err(|_| "下载记录地址无效")?)?;
    record.headers = headers(Some(record.headers))?;
    let target = normalize_record_destination(root, &mut record)?;
    recover_publication(root, &mut record)?;
    if record.status.state == "completed" && !target.is_file() {
        record.status.state = "failed".into();
        record.status.error = Some("已下载文件已移动或删除".into());
        record.status.files.clear();
    } else if record.status.state == "completed" {
        record.status.files = vec![target.to_string_lossy().into_owned()];
    }
    // A crash after recording completion but before unlinking the staging name
    // must not keep the whole file alive after the user later removes its output.
    let _ = cleanup_completed_partial(root, &record);
    if record.status.state == "cancelled" {
        // Cancellation was already committed before the previous process quit.
        let _ = fs::remove_file(checked_partial(root, id)?);
    }
    if matches!(
        record.status.state.as_str(),
        "downloading" | "queued" | "paused"
    ) {
        record.status.state = "paused".into();
        record.status.stage = "queued_engine".into();
        record.status.error = Some("应用曾退出，前台下载已暂停；点击继续可断点续传".into());
        record.status.completed_bytes = fs::metadata(checked_partial(root, id)?)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
    }
    record.status.speed_bytes_per_second = 0;
    record.status.connections = 0;
    // Persist normalization of pre-fix aliases as well as interrupted state.
    persist(root, &record)?;
    Ok(record)
}

fn snapshot(task: &Task) -> Result<Status, String> {
    Ok(task
        .record
        .lock()
        .map_err(|_| "下载进度不可用")?
        .status
        .clone())
}

fn launch(task: Arc<Task>, replacement: Option<reqwest::Url>) -> Result<Status, String> {
    let status = prepare_launch(&task, replacement)?;
    if status.state == "completed" {
        return Ok(status);
    }
    tauri::async_runtime::spawn(async move {
        let result = transfer_with_retries(&task, Duration::from_secs(1)).await;
        if let Ok(mut record) = task.record.lock() {
            let control = task.control.load(Ordering::Acquire);
            if record.status.state == "completed" {
                // Completion and stop requests are serialized by this record lock.
            } else if control != 0 {
                record.status.state = if control == 2 { "cancelled" } else { "paused" }.into();
                record.status.error = None;
                if control == 2 {
                    if let Ok(part) = checked_partial(&task.root, &record.id) {
                        let _ = fs::remove_file(part);
                    }
                }
            } else if let Err(error) = result {
                record.status.state = "failed".into();
                record.status.error = Some(error);
            }
            record.status.speed_bytes_per_second = 0;
            record.status.connections = 0;
            let _ = persist(&task.root, &record);
        }
        task.running.store(false, Ordering::Release);
    });
    Ok(status)
}

fn prepare_launch(task: &Task, replacement: Option<reqwest::Url>) -> Result<Status, String> {
    // Stop requests use this same record lock. Never expose running=true then
    // reset control outside the lock: a pause between those steps would be lost.
    let mut record = task.record.lock().map_err(|_| "下载进度不可用")?;
    if record.status.state == "completed" {
        return Ok(record.status.clone());
    }
    if task.running.load(Ordering::Acquire) {
        return Err("上一个下载请求仍在停止，请稍后再继续".into());
    }
    recover_publication(&task.root, &mut record)?;
    if record.status.state == "completed" {
        return Ok(record.status.clone());
    }
    if !matches!(record.status.state.as_str(), "paused" | "failed" | "queued") {
        return Err("只有暂停、失败或排队的任务可以继续下载".into());
    }
    let previous = record.clone();
    let previous_control = task.control.load(Ordering::Acquire);
    {
        let tasks = registry().lock().map_err(|_| "下载任务状态不可用")?;
        let active = tasks
            .values()
            .filter(|task| task.running.load(Ordering::Acquire))
            .count();
        if active >= MAX_ACTIVE {
            return Err("最多同时下载 3 个文件，请暂停其他任务后继续".into());
        }
        task.running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "上一个下载请求仍在停止，请稍后再继续")?;
    }
    task.control.store(0, Ordering::Release);
    if let Some(replacement) = replacement {
        record.url = replacement.into();
        record.replacement_pending = true;
    }
    record.status.state = "downloading".into();
    record.status.stage = "connecting".into();
    record.status.error = None;
    if let Err(error) = persist(&task.root, &record) {
        *record = previous;
        task.running.store(false, Ordering::Release);
        task.control.store(previous_control, Ordering::Release);
        return Err(error);
    }
    Ok(record.status.clone())
}

#[derive(Debug)]
enum TransferError {
    Stop(String),
    Retry {
        message: String,
        retry_after: Duration,
    },
}

impl From<String> for TransferError {
    fn from(message: String) -> Self {
        Self::Stop(message)
    }
}

impl From<&str> for TransferError {
    fn from(message: &str) -> Self {
        Self::Stop(message.to_owned())
    }
}

impl TransferError {
    fn message(self) -> String {
        match self {
            Self::Stop(message) | Self::Retry { message, .. } => message,
        }
    }

    fn transport(label: &str, error: reqwest::Error) -> Self {
        let reason = network::request_error(&error);
        let retry = [
            "[NETWORK_TIMEOUT]",
            "[NETWORK_CONNECT]",
            "[NETWORK_DNS]",
            "[NETWORK_READ]",
        ]
        .iter()
        .any(|prefix| reason.starts_with(prefix));
        let message = format!("{label}：{reason}");
        if retry {
            Self::Retry {
                message,
                retry_after: Duration::ZERO,
            }
        } else {
            Self::Stop(message)
        }
    }

    fn http(response: &reqwest::Response) -> Self {
        let status = response.status();
        let message = format!("下载来源返回 HTTP {status}");
        if !matches!(status.as_u16(), 408 | 500 | 502 | 503 | 504) {
            return Self::Stop(message);
        }
        let retry_after = match response.headers().get(reqwest::header::RETRY_AFTER) {
            None => Duration::ZERO,
            Some(value) => {
                // Never shorten the wait requested by the source. A long or
                // date-form instruction falls back to manual retry.
                let Some(seconds) = value
                    .to_str()
                    .ok()
                    .and_then(|text| text.trim().parse::<u64>().ok())
                    .filter(|seconds| *seconds <= MAX_RETRY_AFTER_SECONDS)
                else {
                    return Self::Stop(message);
                };
                Duration::from_secs(seconds)
            }
        };
        Self::Retry {
            message,
            retry_after,
        }
    }
}

fn trustworthy_resume(record: &Record, offset: u64) -> bool {
    strong_etag(record.etag.as_deref()).is_some()
        && record.effective_object_url.is_some()
        && record.effective_url_sha256.is_some()
        && record.status.total_bytes > offset
}

async fn transfer_with_retries(task: &Task, base_delay: Duration) -> Result<(), String> {
    for attempt in 0..=AUTO_RETRIES {
        match transfer_once(task, attempt > 0).await {
            Ok(()) => return Ok(()),
            Err(TransferError::Retry {
                message,
                retry_after,
            }) if attempt < AUTO_RETRIES => {
                let delay = retry_after.max(base_delay * (1 << attempt));
                {
                    let mut record = task.record.lock().map_err(|_| "下载任务不可用")?;
                    if task.control.load(Ordering::Acquire) != 0 {
                        return Ok(());
                    }
                    let offset = match fs::metadata(checked_partial(&task.root, &record.id)?) {
                        Ok(metadata) => metadata.len(),
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
                        Err(error) => return Err(format!("读取下载断点失败：{error}")),
                    };
                    if offset > 0 && !trustworthy_resume(&record, offset) {
                        return Err(format!(
                            "{message}；无法核实断点，已保留已下载内容，请手动重试"
                        ));
                    }
                    record.status.stage = "retry_wait".into();
                    record.status.speed_bytes_per_second = 0;
                    record.status.connections = 0;
                    record.status.error = Some(format!(
                        "{message}。本轮等待 {} 秒后自动重试（{}/{AUTO_RETRIES}）",
                        delay.as_secs(), attempt + 1
                    ));
                }
                if until_stopped(task, tokio::time::sleep(delay))
                    .await
                    .is_none()
                {
                    return Ok(());
                }
                let mut record = task.record.lock().map_err(|_| "下载任务不可用")?;
                if task.control.load(Ordering::Acquire) != 0 {
                    return Ok(());
                }
                record.status.stage = "connecting".into();
                record.status.error = None;
            }
            Err(failure) => return Err(failure.message()),
        }
    }
    unreachable!("each final transfer attempt returns")
}

#[cfg(test)]
async fn transfer(task: &Task) -> Result<(), String> {
    transfer_once(task, false)
        .await
        .map_err(TransferError::message)
}

async fn transfer_once(task: &Task, preserve_partial: bool) -> Result<(), TransferError> {
    let record = task.record.lock().map_err(|_| "下载任务不可用")?.clone();
    let target = destination(&task.root, &record)?;
    if target.exists() {
        return Err("目标文件已存在，未覆盖；请修改文件名后重试".into());
    }
    let part = checked_partial(&task.root, &record.id)?;
    if fs::symlink_metadata(&part)
        .is_ok_and(|metadata| !metadata.is_file() || safe_fs::is_reparse(&metadata))
    {
        return Err("下载临时文件无效".into());
    }
    let partial_bytes = fs::metadata(&part)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    let mut offset = partial_bytes;
    let strict_resume = preserve_partial && offset > 0;
    if strict_resume && !trustworthy_resume(&record, offset) {
        return Err("无法核实断点，已保留已下载内容，请手动重试".into());
    }
    if offset > MAX_BYTES {
        return Err("临时文件超过 64 GiB 限制".into());
    }
    if record.status.total_bytes > 0 && offset == record.status.total_bytes {
        // The previous process may have received the last byte before it could
        // durably mark 'checking'. Re-fetch instead of issuing an invalid EOF range.
        offset = 0;
    }
    let client = download_client()?;
    // Without a server identity, resuming could silently concatenate two versions.
    let strong = strong_etag(record.etag.as_deref());
    let validator = if record.replacement_pending {
        strong
            .filter(|_| record.effective_object_url.is_some() && record.status.total_bytes > offset)
    } else {
        strong.or(record.last_modified.as_deref())
    };
    // Old records without a complete effective-URL identity cannot prove that
    // two query-selected resources share an object, even with the same ETag.
    // Keep their bytes until a validated full response is ready to replace them.
    if validator.is_none() || record.effective_url_sha256.is_none() {
        offset = 0;
    }
    let mut full_retry = offset == 0 && (record.replacement_pending || partial_bytes > 0);
    let mut response = loop {
        let mut request = client
            .get(&record.url)
            .header(reqwest::header::ACCEPT_ENCODING, "identity");
        for (name, value) in &record.headers {
            request = request.header(name, value);
        }
        if offset > 0 {
            request = request
                .header(reqwest::header::RANGE, format!("bytes={offset}-"))
                .header(reqwest::header::IF_RANGE, validator.unwrap());
        }
        let Some(response) = until_stopped(task, request.send()).await else {
            return Ok(());
        };
        let response =
            response.map_err(|error| TransferError::transport("连接下载来源失败", error))?;
        if strict_resume {
            if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                return Err("来源拒绝原续传位置，已保留原下载断点，请手动重试".into());
            }
            // A redirect can select a different object on the same path via its
            // query. Check the entire effective URL without recording its query.
            if response.status().is_success()
                && (!matches_replacement(&record, &response, offset)
                    || record.effective_url_sha256.as_deref()
                        != Some(effective_url_sha256(response.url()).as_str()))
            {
                return Err("自动续传未确认同一文件和断点，已保留原下载断点，请手动重试".into());
            }
        }
        if offset > 0
            && (response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE
                || (record.replacement_pending
                    && response.status() == reqwest::StatusCode::PARTIAL_CONTENT
                    && !matches_replacement(&record, &response, offset))
                || (response.status() == reqwest::StatusCode::PARTIAL_CONTENT
                    && record
                        .effective_object_url
                        .as_ref()
                        .is_some_and(|path| *path != object_url(response.url())))
                || (response.status() == reqwest::StatusCode::PARTIAL_CONTENT
                    && !record.replacement_pending
                    && record.effective_url_sha256.as_deref().is_some_and(|previous| {
                        previous != effective_url_sha256(response.url()).as_str()
                    })))
        {
            // An obsolete offset (for example, an upstream file that shrank)
            // must not cause every retry to repeat the same failing Range.
            // Do not touch the old partial until the complete response below
            // passes status, encoding, type and length checks.
            offset = 0;
            full_retry = true;
            continue;
        }
        break response;
    };
    if task.control.load(Ordering::Acquire) != 0 {
        return Ok(());
    }
    if !response.status().is_success() {
        return Err(TransferError::http(&response));
    }
    if (record.replacement_pending || partial_bytes > 0)
        && response.status() != reqwest::StatusCode::PARTIAL_CONTENT
    {
        full_retry = true;
    }
    if full_retry
        && (response.status() != reqwest::StatusCode::OK
            || response
                .headers()
                .contains_key(reqwest::header::CONTENT_RANGE)
            || response.content_length() == Some(0))
    {
        return Err("来源未返回完整文件响应，已保留原下载断点".into());
    }
    if response
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .is_some_and(|value| !value.as_bytes().eq_ignore_ascii_case(b"identity"))
    {
        return Err("下载来源忽略 identity 编码要求，未将压缩传输拼接为下载文件".into());
    }
    let (total, expected_response_bytes) = if response.status()
        == reqwest::StatusCode::PARTIAL_CONTENT
    {
        let range = response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .ok_or("续传响应缺少 Content-Range")?;
        let (start, end, total) = parse_range(range)?;
        if start != offset || end < start {
            return Err("来源返回了错误的续传位置，未拼接文件".into());
        }
        let expected_bytes = end - start + 1;
        if response
            .content_length()
            .is_some_and(|length| length != expected_bytes)
        {
            return Err("续传响应长度与 Content-Range 不一致，未拼接文件".into());
        }
        if offset > 0 {
            let changed_validator = if strong.is_some() {
                response
                    .headers()
                    .get(reqwest::header::ETAG)
                    .is_some_and(|value| {
                        Some(value.as_bytes()) != record.etag.as_deref().map(str::as_bytes)
                    })
            } else {
                response
                    .headers()
                    .get(reqwest::header::LAST_MODIFIED)
                    .is_some_and(|value| {
                        Some(value.as_bytes()) != record.last_modified.as_deref().map(str::as_bytes)
                    })
            };
            if changed_validator {
                // Preserve the old partial for now, but retry with a fresh full
                // request instead of repeating an invalid mixed-version resume.
                let mut current = task.record.lock().map_err(|_| "下载任务不可用")?;
                current.etag = None;
                current.last_modified = None;
                persist(&task.root, &current)?;
                return Err("下载来源文件版本已变化，未拼接旧内容；重试将重新下载".into());
            }
        }
        (total, Some(expected_bytes))
    } else {
        offset = 0;
        (
            response.content_length().unwrap_or(0),
            response.content_length(),
        )
    };
    if total > MAX_BYTES {
        return Err("单个文件超过 64 GiB，未开始下载".into());
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("text/html") {
        return Err("来源返回的是网页或验证页面，没有可下载文件".into());
    }
    // A chunked 200 response can be empty without declaring Content-Length: 0.
    // Prove that the replacement contains bytes before truncating the old part.
    let mut first_chunk = None;
    if full_retry {
        loop {
            let Some(next) = until_stopped(task, response.chunk()).await else {
                return Ok(());
            };
            match next.map_err(|error| TransferError::transport("下载连接中断", error))? {
                Some(chunk) if !chunk.is_empty() => {
                    first_chunk = Some(chunk);
                    break;
                }
                Some(_) => continue,
                None => return Err("来源返回空文件，已保留原下载断点".into()),
            }
        }
    }
    if task.control.load(Ordering::Acquire) != 0 {
        return Ok(());
    }
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(offset > 0)
        .truncate(false)
        .open(&part)
        .map_err(|error| format!("创建下载临时文件失败：{error}"))?;
    {
        let mut current = task.record.lock().map_err(|_| "下载任务不可用")?;
        if task.control.load(Ordering::Acquire) != 0 {
            return Ok(());
        }
        let mut receiving = current.clone();
        // An accepted If-Range response can omit representation headers.
        // Keep omitted validators only when appending to the verified partial.
        let response_validator = |name, previous: &Option<String>| {
            match response.headers().get(name) {
                Some(value) => value.to_str().ok().map(str::to_string),
                None if offset > 0 => previous.clone(),
                None => None,
            }
        };
        receiving.etag = response_validator(reqwest::header::ETAG, &current.etag);
        receiving.last_modified =
            response_validator(reqwest::header::LAST_MODIFIED, &current.last_modified);
        receiving.effective_object_url = Some(object_url(response.url()));
        receiving.effective_url_sha256 = Some(effective_url_sha256(response.url()));
        receiving.r2_object_sha256 = r2_object_sha256(response.url());
        receiving.replacement_pending = false;
        receiving.status.total_bytes = total;
        receiving.status.completed_bytes = offset;
        receiving.status.stage = "downloading".into();
        receiving.status.error = None;
        receiving.status.connections = 1;
        let bytes = record_bytes(&receiving)?;
        if offset == 0 && partial_bytes > 0 {
            // Commit an invalidation before truncating. If saving it fails,
            // preserve the old bytes. If the process exits later, a record
            // can never pair the new validator with the old bytes.
            let mut restarting = current.clone();
            restarting.etag = None;
            restarting.last_modified = None;
            restarting.effective_object_url = None;
            restarting.effective_url_sha256 = None;
            restarting.r2_object_sha256 = None;
            persist(&task.root, &restarting)?;
            *current = restarting;
            file.set_len(0)
                .and_then(|_| file.sync_all())
                .map_err(|error| format!("重开下载临时文件失败：{error}"))?;
        }
        persist_record_bytes(&task.root, &receiving.id, &bytes)?;
        *current = receiving;
    }
    let began = Instant::now();
    let mut completed = offset;
    let mut checkpoint = Instant::now();
    loop {
        let next = if let Some(chunk) = first_chunk.take() {
            Ok(Some(chunk))
        } else {
            let Some(next) = until_stopped(task, response.chunk()).await else {
                file.sync_all().map_err(|error| error.to_string())?;
                return Ok(());
            };
            next
        };
        let Some(chunk) = next.map_err(|error| TransferError::transport("下载连接中断", error))?
        else {
            break;
        };
        if task.control.load(Ordering::Acquire) != 0 {
            file.sync_all().map_err(|error| error.to_string())?;
            return Ok(());
        }
        completed = completed
            .checked_add(chunk.len() as u64)
            .ok_or("文件大小超出范围")?;
        if completed > MAX_BYTES
            || (total > 0 && completed > total)
            || expected_response_bytes.is_some_and(|expected| completed - offset > expected)
        {
            return Err("下载文件超过来源声明的大小，未发布文件".into());
        }
        file.write_all(&chunk)
            .map_err(|error| format!("写入下载文件失败，请检查剩余空间：{error}"))?;
        if record.speed_limit > 0 {
            let expected =
                Duration::from_secs_f64((completed - offset) as f64 / record.speed_limit as f64);
            loop {
                let wait = expected.saturating_sub(began.elapsed());
                if wait.is_zero() {
                    break;
                }
                if until_stopped(task, tokio::time::sleep(wait.min(Duration::from_secs(1))))
                    .await
                    .is_none()
                {
                    file.sync_all().map_err(|error| error.to_string())?;
                    return Ok(());
                }
            }
        }
        let mut current = task.record.lock().map_err(|_| "下载任务不可用")?;
        current.status.completed_bytes = completed;
        current.status.speed_bytes_per_second =
            ((completed - offset) as f64 / began.elapsed().as_secs_f64().max(0.001)) as u64;
        if checkpoint.elapsed() >= Duration::from_secs(2) {
            persist(&task.root, &current)?;
            checkpoint = Instant::now();
        }
    }
    if completed == 0
        || (total > 0 && completed != total)
        || expected_response_bytes.is_some_and(|expected| completed - offset != expected)
    {
        let message = "文件未完整传输，保留临时文件以便继续".into();
        return Err(if completed > offset && total > completed {
            TransferError::Retry {
                message,
                retry_after: Duration::ZERO,
            }
        } else {
            TransferError::Stop(message)
        });
    }
    file.sync_all()
        .map_err(|error| format!("保存下载文件失败：{error}"))?;
    drop(file);
    let mut current = task.record.lock().map_err(|_| "下载任务不可用")?;
    if task.control.load(Ordering::Acquire) != 0 {
        return Ok(());
    }
    let checked = destination(&task.root, &current)?;
    if checked != target {
        return Err("下载目标目录发生变化，未发布文件".into());
    }
    current.status.stage = "checking".into();
    current.status.total_bytes = completed;
    current.status.completed_bytes = completed;
    #[cfg(target_os = "android")]
    {
        current.publication_identity = Some(publication_identity(&part)?);
    }
    persist(&task.root, &current)?;
    recover_publication(&task.root, &mut current)?;
    Ok(())
}

fn parse_range(value: &str) -> Result<(u64, u64, u64), String> {
    let (range, total) = value
        .strip_prefix("bytes ")
        .and_then(|value| value.split_once('/'))
        .ok_or("续传 Content-Range 无效")?;
    let (start, end) = range.split_once('-').ok_or("续传 Content-Range 无效")?;
    let start = start.parse::<u64>().map_err(|_| "续传起点无效")?;
    let end = end.parse::<u64>().map_err(|_| "续传终点无效")?;
    let total = total.parse::<u64>().map_err(|_| "续传总长度无效")?;
    if end < start || end >= total || total > MAX_BYTES {
        return Err("续传长度不一致".into());
    }
    Ok((start, end, total))
}

fn matches_replacement(record: &Record, response: &reqwest::Response, offset: u64) -> bool {
    response.status() == reqwest::StatusCode::PARTIAL_CONTENT
        && record.effective_object_url.as_deref() == Some(object_url(response.url()).as_str())
        && same_resume_object(record, response.url())
        && strong_etag(record.etag.as_deref()).is_some_and(|etag| {
            response
                .headers()
                .get(reqwest::header::ETAG)
                .is_some_and(|value| value.as_bytes() == etag.as_bytes())
        })
        && response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| parse_range(value).ok())
            .is_some_and(|(start, end, total)| {
                start == offset
                    && end + 1 == total
                    && total == record.status.total_bytes
                    && response
                        .content_length()
                        .is_none_or(|length| length == end - start + 1)
            })
}

#[tauri::command]
pub fn mobile_http_start(
    app: tauri::AppHandle,
    url: String,
    directory: String,
    filename: Option<String>,
    headers: Option<HashMap<String, String>>,
    speed_limit_bytes_per_second: Option<u64>,
) -> Result<Status, String> {
    let root = private_root(&app)?;
    if url.len() > 16_384 {
        return Err("下载地址过长".into());
    }
    let parsed = reqwest::Url::parse(&url).map_err(|_| "下载地址无效")?;
    network::public_url(&parsed)?;
    let filename = filename
        .or_else(|| {
            parsed
                .path_segments()
                .and_then(|mut value| value.next_back())
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "download.bin".into());
    valid_filename(&filename)?;
    let id = format!(
        "{:x}",
        Sha256::digest(
            format!(
                "{}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos(),
                NONCE.fetch_add(1, Ordering::Relaxed)
            )
            .as_bytes()
        )
    );
    let mut record = Record {
        version: 1,
        id: id.clone(),
        url,
        directory,
        filename: filename.clone(),
        headers: self::headers(headers)?,
        speed_limit: speed_limit_bytes_per_second.unwrap_or(0),
        etag: None,
        last_modified: None,
        effective_object_url: None,
        effective_url_sha256: None,
        r2_object_sha256: None,
        replacement_pending: false,
        publication_identity: None,
        status: Status {
            engine_task_id: id.clone(),
            filename,
            directory: None,
            state: "queued".into(),
            total_bytes: 0,
            completed_bytes: 0,
            speed_bytes_per_second: 0,
            files: Vec::new(),
            stage: "queued_engine".into(),
            connections: 0,
            error: None,
        },
    };
    if normalize_record_destination(&root, &mut record)?.exists() {
        return Err("目标文件已存在，未覆盖；请修改文件名后重试".into());
    }
    persist(&root, &record)?;
    let task = Arc::new(Task {
        root,
        record: Mutex::new(record),
        control: AtomicU8::new(1),
        running: AtomicBool::new(false),
        changed: tokio::sync::Notify::new(),
    });
    registry()
        .lock()
        .map_err(|_| "下载任务状态不可用")?
        .insert(id, task.clone());
    launch(task, None)
}

#[tauri::command]
pub fn mobile_http_status(app: tauri::AppHandle, task_id: String) -> Result<Status, String> {
    let task = load(&app, &task_id)?;
    snapshot(&task)
}

#[tauri::command]
pub fn mobile_http_resume(
    app: tauri::AppHandle,
    task_id: String,
    replacement_url: Option<String>,
) -> Result<Status, String> {
    let task = load(&app, &task_id)?;
    if snapshot(&task)?.state == "completed" {
        return snapshot(&task);
    }
    let replacement = replacement_url
        .as_deref()
        .map(checked_replacement_url)
        .transpose()?;
    launch(task, replacement)
}

async fn stop(app: tauri::AppHandle, id: String, cancel: bool) -> Result<Status, String> {
    let task = load(&app, &id)?;
    stop_task(task, cancel).await
}

async fn stop_task(task: Arc<Task>, cancel: bool) -> Result<Status, String> {
    {
        let mut record = task.record.lock().map_err(|_| "下载任务不可用")?;
        if record.status.state == "completed" {
            return Ok(record.status.clone());
        }
        // A simultaneous pause must never downgrade an already requested cancel.
        let cancel = cancel
            || record.status.state == "cancelled"
            || task.control.load(Ordering::Acquire) == 2;
        let mut stopped = record.clone();
        stopped.status.state = if cancel { "cancelled" } else { "paused" }.into();
        stopped.status.speed_bytes_per_second = 0;
        stopped.status.connections = 0;
        stopped.status.error = None;
        let part = checked_partial(&task.root, &record.id)?;
        stopped.status.completed_bytes = fs::metadata(&part)
            .map(|metadata| metadata.len())
            .unwrap_or(record.status.completed_bytes);
        persist(&task.root, &stopped)?;
        *record = stopped;
        task.control
            .store(if cancel { 2 } else { 1 }, Ordering::Release);
        if cancel && !task.running.load(Ordering::Acquire) {
            let _ = fs::remove_file(part);
        }
    }
    task.changed.notify_one();
    // Return only after the current socket/sleep/file handle is released, so an
    // immediate 'resume' is safe. A bounded failure is explicit to the caller.
    let deadline = Instant::now() + Duration::from_secs(3);
    while task.running.load(Ordering::Acquire) {
        if Instant::now() >= deadline {
            return Err("下载任务正在停止，请稍后重试".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    snapshot(&task)
}

#[tauri::command]
pub async fn mobile_http_pause(app: tauri::AppHandle, task_id: String) -> Result<Status, String> {
    stop(app, task_id, false).await
}
#[tauri::command]
pub async fn mobile_http_cancel(app: tauri::AppHandle, task_id: String) -> Result<Status, String> {
    stop(app, task_id, true).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn fixture(url: String, speed_limit: u64) -> Arc<Task> {
        let root = std::env::temp_dir().join(format!(
            "acgn-mobile-http-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NONCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(root.join(".http-tasks")).unwrap();
        let root = fs::canonicalize(root).unwrap();
        Arc::new(Task {
            record: Mutex::new(Record {
                version: 1,
                id: "a".repeat(64),
                url,
                directory: root.join("Incoming").to_string_lossy().into_owned(),
                filename: "archive.zip".into(),
                headers: HashMap::new(),
                speed_limit,
                etag: None,
                last_modified: None,
                effective_object_url: None,
                effective_url_sha256: None,
                r2_object_sha256: None,
                replacement_pending: false,
                publication_identity: None,
                status: Status {
                    engine_task_id: "a".repeat(64),
                    filename: "archive.zip".into(),
                    directory: None,
                    state: "downloading".into(),
                    total_bytes: 0,
                    completed_bytes: 0,
                    speed_bytes_per_second: 0,
                    files: Vec::new(),
                    stage: "connecting".into(),
                    connections: 0,
                    error: None,
                },
            }),
            root,
            control: AtomicU8::new(0),
            running: AtomicBool::new(true),
            changed: tokio::sync::Notify::new(),
        })
    }

    #[test]
    fn interrupted_download_with_long_source_address_still_restores_its_checkpoint() {
        let url = format!("https://example.org/{}/archive.zip?signature=fixture", "x".repeat(15_950));
        assert!(url.len() < 16_384);
        let task = fixture(url.clone(), 0);
        let mut record = task.record.lock().unwrap().clone();
        record.headers.insert("user-agent".into(), "x".repeat(2048));
        let path = record_path(&task.root, &record.id);
        persist(&task.root, &record).unwrap();
        assert!(fs::metadata(&path).unwrap().len() < 32 * 1024);

        let effective = reqwest::Url::parse(&url).unwrap();
        record.effective_object_url = Some(object_url(&effective));
        record.effective_url_sha256 = Some(effective_url_sha256(&effective));
        record.etag = Some("\"fixture-v1\"".into());
        record.status.total_bytes = 8;
        record.status.connections = 1;
        let part = partial_path(&task.root, &record.id);
        fs::write(&part, b"1234").unwrap();
        persist(&task.root, &record).unwrap();
        assert!(fs::metadata(&path).unwrap().len() > 32 * 1024);

        let restored = restore_record(&task.root, &record.id).unwrap();
        assert_eq!(restored.status.state, "paused");
        assert_eq!(restored.status.completed_bytes, 4);
        assert_eq!(restored.status.connections, 0);
        assert_eq!(restored.url, url);
        assert_eq!(restored.etag, record.etag);
        assert_eq!(restored.headers, record.headers);
        assert!(trustworthy_resume(&restored, 4));
        assert_eq!(fs::read(&part).unwrap(), b"1234");
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn oversized_checkpoint_cannot_replace_a_recoverable_record() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let mut record = task.record.lock().unwrap().clone();
        let path = record_path(&task.root, &record.id);
        let part = partial_path(&task.root, &record.id);
        persist(&task.root, &record).unwrap();
        fs::write(&part, b"1234").unwrap();
        let previous = fs::read(&path).unwrap();

        record.status.error = Some("x".repeat(MAX_RECORD_BYTES));
        assert!(persist(&task.root, &record).unwrap_err().contains("超过"));
        assert_eq!(fs::read(&path).unwrap(), previous);
        assert_eq!(fs::read(&part).unwrap(), b"1234");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 2);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn pausing_an_already_cancelled_record_keeps_cancellation() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let id = {
            let mut record = task.record.lock().unwrap();
            record.status.state = "cancelled".into();
            persist(&task.root, &record).unwrap();
            record.id.clone()
        };
        task.control.store(1, Ordering::Release);
        task.running.store(false, Ordering::Release);
        let stopped = stop_task(task.clone(), false).await.unwrap();
        assert_eq!(stopped.state, "cancelled");
        assert_eq!(read_record(&task.root, &id).unwrap().status.state, "cancelled");
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[cfg(windows)]
    const OLD_PROGRESS: &[u8] = br#"{"status":{"completedBytes":0,"stage":"downloading"}}"#;
    #[cfg(windows)]
    const NEW_PROGRESS: &[u8] = br#"{"status":{"completedBytes":8,"stage":"checking"}}"#;
    #[cfg(windows)]
    const PARTIAL_BYTES: &[u8] = b"ABCDEFGH";

    #[cfg(windows)]
    fn save_record_fixture(task: &Task) -> (PathBuf, PathBuf, PathBuf) {
        let id = task.record.lock().unwrap().id.clone();
        let target = record_path(&task.root, &id);
        let temporary = target.with_extension("tmp");
        let partial = partial_path(&task.root, &id);
        fs::write(&target, OLD_PROGRESS).unwrap();
        fs::write(&temporary, NEW_PROGRESS).unwrap();
        fs::write(&partial, PARTIAL_BYTES).unwrap();
        (target, temporary, partial)
    }

    #[cfg(windows)]
    fn hold_record_without_delete_sharing(path: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;

        OpenOptions::new()
            .read(true)
            .share_mode(0x0000_0003) // FILE_SHARE_READ | FILE_SHARE_WRITE
            .open(path)
            .unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn progress_replace_retries_after_releasing_either_file() {
        for hold_temporary in [false, true] {
            let task = fixture("http://127.0.0.1/archive.zip".into(), 0);
            let (target, temporary, partial) = save_record_fixture(&task);
            let mut held = Some(hold_record_without_delete_sharing(if hold_temporary {
                &temporary
            } else {
                &target
            }));

            replace_record_file_with_wait(&temporary, &target, |delay| {
                assert_eq!(fs::read(&target).unwrap(), OLD_PROGRESS);
                assert_eq!(fs::read(&temporary).unwrap(), NEW_PROGRESS);
                assert_eq!(fs::read(&partial).unwrap(), PARTIAL_BYTES);
                if let Some(handle) = held.take() {
                    drop(handle);
                } else {
                    std::thread::sleep(delay);
                }
            })
            .unwrap();

            assert!(
                held.is_none(),
                "the real sharing conflict must trigger a retry"
            );
            assert_eq!(fs::read(&target).unwrap(), NEW_PROGRESS);
            assert_eq!(fs::read(&partial).unwrap(), PARTIAL_BYTES);
            assert!(!temporary.exists());
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn progress_replace_stops_retrying_a_held_file_without_changing_either_copy() {
        let task = fixture("http://127.0.0.1/archive.zip".into(), 0);
        let (target, temporary, partial) = save_record_fixture(&task);
        let held = hold_record_without_delete_sharing(&target);
        let mut waits = Vec::new();

        let error = replace_record_file_with_wait(&temporary, &target, |delay| {
            waits.push(delay);
            assert!(waits.len() <= 4);
        })
        .unwrap_err();

        assert!(matches!(error.raw_os_error(), Some(5 | 32)));
        assert_eq!(waits, [10, 20, 40, 80].map(Duration::from_millis));
        assert_eq!(fs::read(&target).unwrap(), OLD_PROGRESS);
        assert_eq!(fs::read(&temporary).unwrap(), NEW_PROGRESS);
        assert_eq!(fs::read(&partial).unwrap(), PARTIAL_BYTES);
        drop(held);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[cfg(unix)]
    fn directory_alias(target: &Path, alias: &Path) {
        std::os::unix::fs::symlink(target, alias).unwrap();
    }

    #[cfg(windows)]
    fn directory_alias(target: &Path, alias: &Path) {
        let result = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(
                dunce::simplified(alias)
                    .to_string_lossy()
                    .replace('/', "\\"),
            )
            .arg(
                dunce::simplified(target)
                    .to_string_lossy()
                    .replace('/', "\\"),
            )
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "Could not create test directory alias: {} {}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
    }

    #[cfg(unix)]
    fn remove_directory_alias(alias: &Path) {
        fs::remove_file(alias).unwrap();
    }

    #[cfg(windows)]
    fn remove_directory_alias(alias: &Path) {
        fs::remove_dir(alias).unwrap();
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn redirected_control_directory_cannot_receive_or_restore_a_download_record() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let record = task.record.lock().unwrap().clone();
        let external = task.root.with_extension("other-journals");
        let control = task.root.join(".http-tasks");
        fs::rename(&control, &external).unwrap();
        directory_alias(&external, &control);
        assert!(persist(&task.root, &record).is_err());
        assert!(fs::read_dir(&external).unwrap().next().is_none());
        let foreign = external.join(format!("{}.json", record.id));
        let bytes = record_bytes(&record).unwrap();
        fs::write(&foreign, &bytes).unwrap();
        assert!(read_record(&task.root, &record.id).is_err());
        assert_eq!(fs::read(&foreign).unwrap(), bytes);
        remove_directory_alias(&control);
        fs::remove_file(foreign).unwrap();
        fs::remove_dir(external).unwrap();
        fs::remove_dir(task.root.as_path()).unwrap();
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn private_directory_alias_normalizes_new_and_restored_records_without_allowing_child_links() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let alias = task.root.with_extension("profile-alias");
        directory_alias(&task.root, &alias);
        let mut record = task.record.lock().unwrap().clone();
        record.directory = alias
            .join("Library/Books/NewSeries")
            .to_string_lossy()
            .into_owned();
        let target = normalize_record_destination(&alias, &mut record).unwrap();
        assert_eq!(
            target,
            task.root.join("Library/Books/NewSeries/archive.zip")
        );
        assert_eq!(Path::new(&record.directory), target.parent().unwrap());
        assert_eq!(
            record.status.directory.as_deref(),
            Some(record.directory.as_str())
        );
        persist(&alias, &record).unwrap();
        let mut legacy_json: serde_json::Value =
            serde_json::from_slice(&fs::read(record_path(&task.root, &record.id)).unwrap())
                .unwrap();
        legacy_json["status"]
            .as_object_mut()
            .unwrap()
            .remove("directory");
        let mut restored: Record = serde_json::from_value(legacy_json).unwrap();
        assert!(restored.status.directory.is_none());
        assert_eq!(
            normalize_record_destination(&alias, &mut restored).unwrap(),
            target
        );
        assert_eq!(
            restored.status.directory.as_deref(),
            Some(restored.directory.as_str())
        );
        // Existing task JSON from before the fix still contains the raw alias.
        restored.directory = alias
            .join("Library/Books/NewSeries")
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            normalize_record_destination(&alias, &mut restored).unwrap(),
            target
        );
        assert_eq!(Path::new(&restored.directory), target.parent().unwrap());

        for directory in [
            alias.join(".http-tasks"),
            alias.join("Library/.hidden"),
            alias.join("../outside"),
            task.root.with_extension("outside"),
        ] {
            record.directory = directory.to_string_lossy().into_owned();
            assert!(destination(&alias, &record).is_err());
        }
        let external = task.root.with_extension("outside");
        fs::create_dir_all(&external).unwrap();
        let external_link = task.root.join("ExternalLink");
        let internal_link = task.root.join("InternalLink");
        directory_alias(&external, &external_link);
        directory_alias(&task.root.join("Library"), &internal_link);
        for directory in [alias.join("ExternalLink"), alias.join("InternalLink/Books")] {
            record.directory = directory.to_string_lossy().into_owned();
            assert_eq!(
                destination(&alias, &record).unwrap_err(),
                "安卓下载目录路径不能包含符号链接"
            );
        }
        remove_directory_alias(&external_link);
        remove_directory_alias(&internal_link);
        remove_directory_alias(&alias);
        fs::remove_dir_all(&external).unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    fn http_server(
        body: Vec<u8>,
        declared_size: usize,
        stall: bool,
    ) -> (
        String,
        std::sync::mpsc::Sender<()>,
        std::thread::JoinHandle<()>,
    ) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (release, receiver) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut headers = [0; 8192];
            let _ = socket.read(&mut headers).unwrap();
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: {declared_size}\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\n").unwrap();
            socket.write_all(&body).unwrap();
            socket.flush().unwrap();
            if stall {
                let _ = receiver.recv_timeout(Duration::from_secs(4));
            }
        });
        (format!("http://{address}/archive.zip"), release, thread)
    }

    fn raw_http_server(response: &'static [u8]) -> (String, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut request = [0; 8192];
            let _ = stream.read(&mut request).unwrap();
            stream.write_all(response).unwrap();
        });
        (format!("http://{address}/archive.zip"), worker)
    }

    fn seed_ordinary_range_identity(task: &Task) {
        let mut record = task.record.lock().unwrap();
        let url = reqwest::Url::parse(&record.url).unwrap();
        record.etag = Some("\"fixture-v1\"".into());
        record.effective_object_url = Some(object_url(&url));
        record.effective_url_sha256 = Some(effective_url_sha256(&url));
    }

    #[tokio::test]
    async fn range_body_cannot_exceed_the_declared_range_even_when_total_size_matches() {
        let (url, server) = raw_http_server(b"HTTP/1.1 206 Partial Content\r\nContent-Type: application/zip\r\nContent-Range: bytes 4-5/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\n5678");
        let task = fixture(url, 0);
        seed_ordinary_range_identity(&task);
        let partial = partial_path(&task.root, &"a".repeat(64));
        fs::write(&partial, b"1234").unwrap();
        assert!(
            transfer(&task).await.is_err(),
            "an inconsistent range was published as a complete file"
        );
        assert_eq!(fs::read(&partial).unwrap(), b"1234");
        assert!(!task.root.join("Incoming/archive.zip").exists());
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn resumed_response_with_changed_validator_does_not_mix_file_versions() {
        let (url, server) = raw_http_server(b"HTTP/1.1 206 Partial Content\r\nContent-Type: application/zip\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v2\"\r\nConnection: close\r\n\r\nBBBB");
        let task = fixture(url, 0);
        seed_ordinary_range_identity(&task);
        let partial = partial_path(&task.root, &"a".repeat(64));
        fs::write(&partial, b"AAAA").unwrap();
        assert!(
            transfer(&task).await.is_err(),
            "old and new versions were combined"
        );
        assert_eq!(fs::read(&partial).unwrap(), b"AAAA");
        assert!(
            task.record.lock().unwrap().etag.is_none(),
            "retry must request a fresh complete file"
        );
        assert!(!task.root.join("Incoming/archive.zip").exists());
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn range_body_without_content_length_still_cannot_overrun_content_range() {
        let (url, server) = raw_http_server(b"HTTP/1.1 206 Partial Content\r\nContent-Type: application/zip\r\nContent-Range: bytes 4-5/8\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\n5678");
        let task = fixture(url, 0);
        seed_ordinary_range_identity(&task);
        let part = partial_path(&task.root, &"a".repeat(64));
        fs::write(&part, b"1234").unwrap();
        assert!(transfer(&task).await.is_err());
        assert_eq!(fs::read(&part).unwrap(), b"1234");
        assert!(!task.root.join("Incoming/archive.zip").exists());
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn valid_range_resumes_and_a_full_response_restarts_without_old_bytes() {
        for (response, expected) in [
            (b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\n5678".as_slice(), b"12345678".as_slice()),
            (b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"fixture-v2\"\r\nConnection: close\r\n\r\nABCDEFGH".as_slice(), b"ABCDEFGH".as_slice()),
        ] {
            let (url, server) = raw_http_server(response);
            let task = fixture(url, 0);
            seed_ordinary_range_identity(&task);
            fs::write(partial_path(&task.root, &"a".repeat(64)), b"1234").unwrap();
            transfer(&task).await.unwrap();
            assert_eq!(snapshot(&task).unwrap().state, "completed");
            assert_eq!(fs::read(task.root.join("Incoming/archive.zip")).unwrap(), expected);
            server.join().unwrap();
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    fn read_http_request(socket: &mut std::net::TcpStream) -> String {
        socket.set_nonblocking(false).unwrap();
        let mut bytes = Vec::new();
        while !bytes.ends_with(b"\r\n\r\n") {
            assert!(bytes.len() < 8192, "fixture request headers exceed bound");
            let mut byte = [0];
            socket.read_exact(&mut byte).unwrap();
            bytes.push(byte[0]);
        }
        String::from_utf8(bytes).unwrap()
    }

    fn accept_http_connection(listener: &std::net::TcpListener) -> std::net::TcpStream {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match listener.accept() {
                Ok((socket, _)) => {
                    // Windows accepted sockets can inherit nonblocking mode
                    // from the listener. Fixture header reads are synchronous.
                    socket.set_nonblocking(false).unwrap();
                    return socket;
                }
                Err(error)
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        && Instant::now() < deadline =>
                {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("fixture HTTP accept failed: {error}"),
            }
        }
    }

    fn replacement_server(
        responses: Vec<Vec<u8>>,
    ) -> (String, Arc<Mutex<Vec<String>>>, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!(
            "http://{}/archive.zip?signature=refreshed-secret",
            listener.local_addr().unwrap()
        );
        let requests = Arc::new(Mutex::new(Vec::new()));
        let captured = requests.clone();
        let server = std::thread::spawn(move || {
            for response in responses {
                let mut socket = accept_http_connection(&listener);
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                socket
                    .set_write_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                captured
                    .lock()
                    .unwrap()
                    .push(read_http_request(&mut socket));
                socket.write_all(&response).unwrap();
                socket.flush().unwrap();
            }
        });
        (url, requests, server)
    }

    fn pending_replacement(url: String) -> Arc<Task> {
        let task = fixture(url.clone(), 0);
        {
            let mut record = task.record.lock().unwrap();
            record.etag = Some("\"fixture-v1\"".into());
            record.last_modified = Some("Wed, 21 Oct 2015 07:28:00 GMT".into());
            let previous_url = reqwest::Url::parse(&url).unwrap();
            record.effective_object_url = Some(object_url(&previous_url));
            record.effective_url_sha256 = Some(effective_url_sha256(&previous_url));
            record.replacement_pending = true;
            record.status.total_bytes = 8;
            record.status.completed_bytes = 4;
        }
        fs::write(partial_path(&task.root, &"a".repeat(64)), b"1234").unwrap();
        task
    }

    #[tokio::test]
    async fn broken_body_automatically_resumes_the_same_object_and_bytes() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"object-v1\"\r\nConnection: close\r\n\r\n1234".to_vec(),
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"object-v1\"\r\nConnection: close\r\n\r\n5678".to_vec(),
        ]);
        let task = fixture(url, 0);
        transfer_with_retries(&task, Duration::ZERO).await.unwrap();
        server.join().unwrap();
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(!requests[0].to_ascii_lowercase().contains("\r\nrange:"));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains("\r\nrange: bytes=4-\r\n"));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains("\r\nif-range: \"object-v1\"\r\n"));
        assert_eq!(
            fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
            b"12345678"
        );
        let status = snapshot(&task).unwrap();
        assert_eq!(status.state, "completed");
        assert_eq!(status.engine_task_id, "a".repeat(64));
        assert!(status.error.is_none());
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn automatic_retry_rejects_changed_final_query_with_same_etag_and_range() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"shared\"\r\nConnection: close\r\n\r\n1234".to_vec(),
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"shared\"\r\nConnection: close\r\n\r\nEFGH".to_vec(),
        ]);
        let mut first_url = reqwest::Url::parse(&url).unwrap();
        first_url.set_query(Some("object=first-private-query"));
        let task = fixture(first_url.to_string(), 0);
        assert!(matches!(
            transfer_once(&task, false).await,
            Err(TransferError::Retry { .. })
        ));
        let id = "a".repeat(64);
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(record_path(&task.root, &id)).unwrap()).unwrap();
        assert_eq!(saved["effectiveObjectUrl"], object_url(&first_url));
        assert_eq!(saved["effectiveUrlSha256"], effective_url_sha256(&first_url));

        // Simulate a resolver changing only the final query between attempts,
        // with real responses but without allowing loopback redirects.
        task.record.lock().unwrap().url = url;
        let result = transfer_once(&task, true).await;
        server.join().unwrap();

        let requests = requests.lock().unwrap();
        assert!(requests[0].starts_with("GET /archive.zip?object=first-private-query "));
        assert!(requests[1].starts_with("GET /archive.zip?signature=refreshed-secret "));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains("\r\nrange: bytes=4-\r\n"));
        let error = result.unwrap_err().message();
        assert!(error.contains("保留原下载断点"));
        assert!(!error.contains("first-private-query"));
        assert!(!error.contains("refreshed-secret"));
        assert_eq!(fs::read(partial_path(&task.root, &id)).unwrap(), b"1234");
        assert!(!task.root.join("Incoming/archive.zip").exists());
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn automatic_retry_will_not_replace_unverifiable_partial_bytes() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\n1234".to_vec(),
        ]);
        let task = fixture(url, 0);
        let error = transfer_with_retries(&task, Duration::ZERO)
            .await
            .unwrap_err();
        assert!(error.contains("无法核实断点"));
        assert!(!error.contains("refreshed-secret"));
        server.join().unwrap();
        assert_eq!(requests.lock().unwrap().len(), 1);
        assert_eq!(
            fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(),
            b"1234"
        );
        fs::remove_dir_all(&task.root).unwrap();

        for reply in [
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"object-v2\"\r\nConnection: close\r\n\r\nABCDEFGH".as_slice(),
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"object-v2\"\r\nConnection: close\r\n\r\nEFGH".as_slice(),
            b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */2\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
        ] {
            let (url, requests, server) = replacement_server(vec![
                b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"object-v1\"\r\nConnection: close\r\n\r\n1234".to_vec(),
                reply.to_vec(),
            ]);
            let task = fixture(url, 0);
            let error = transfer_with_retries(&task, Duration::ZERO).await.unwrap_err();
            assert!(error.contains("保留原下载断点"));
            server.join().unwrap();
            assert_eq!(requests.lock().unwrap().len(), 2);
            assert_eq!(fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(), b"1234");
            assert!(!task.root.join("Incoming/archive.zip").exists());
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn retries_are_bounded_and_do_not_reissue_denials_or_long_server_waits() {
        for (status, header, count) in [
            ("503 Service Unavailable", "", 3),
            ("503 Service Unavailable", "Retry-After: 90\r\n", 1),
            (
                "503 Service Unavailable",
                "Retry-After: Wed, 21 Oct 2015 07:28:00 GMT\r\n",
                1,
            ),
            ("429 Too Many Requests", "Retry-After: 1\r\n", 1),
            ("403 Forbidden", "", 1),
            ("404 Not Found", "", 1),
        ] {
            let response = format!(
                "HTTP/1.1 {status}\r\n{header}Content-Length: 0\r\nConnection: close\r\n\r\n"
            );
            let (url, requests, server) = replacement_server(vec![response.into_bytes(); count]);
            let task = fixture(url, 0);
            let error = transfer_with_retries(&task, Duration::ZERO)
                .await
                .unwrap_err();
            server.join().unwrap();
            assert!(error.contains(status));
            assert_eq!(requests.lock().unwrap().len(), count);
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn temporary_http_failure_observes_retry_after_then_completes() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\n12345678".to_vec(),
        ]);
        let task = fixture(url, 0);
        let started = Instant::now();
        transfer_with_retries(&task, Duration::ZERO).await.unwrap();
        server.join().unwrap();
        assert!(started.elapsed() >= Duration::from_secs(1));
        assert_eq!(requests.lock().unwrap().len(), 2);
        assert_eq!(
            fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
            b"12345678"
        );
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn pause_and_cancel_interrupt_the_retry_delay() {
        for cancel in [false, true] {
            let (url, requests, server) = replacement_server(vec![
                b"HTTP/1.1 503 Service Unavailable\r\nRetry-After: 10\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
            ]);
            let task = pending_replacement(url);
            let worker = tokio::spawn({
                let task = task.clone();
                async move {
                    let result = transfer_with_retries(&task, Duration::ZERO).await;
                    task.running.store(false, Ordering::Release);
                    result
                }
            });
            tokio::time::timeout(Duration::from_secs(3), async {
                while snapshot(&task).unwrap().stage != "retry_wait" {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            })
            .await
            .unwrap();
            let waiting = snapshot(&task).unwrap();
            assert_eq!(waiting.state, "downloading");
            assert_eq!(waiting.speed_bytes_per_second, 0);
            let message = waiting.error.unwrap();
            assert!(message.contains("HTTP 503") && message.contains("10 秒") && message.contains("1/2"));
            let status =
                tokio::time::timeout(Duration::from_secs(1), stop_task(task.clone(), cancel))
                    .await
                    .unwrap()
                    .unwrap();
            assert_eq!(status.state, if cancel { "cancelled" } else { "paused" });
            worker.await.unwrap().unwrap();
            server.join().unwrap();
            assert_eq!(requests.lock().unwrap().len(), 1);
            assert!(!task.root.join("Incoming/archive.zip").exists());
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn refreshed_link_cannot_join_different_query_selected_files() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nEFGH".to_vec(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nABCDEFGH".to_vec(),
        ]);
        let task = pending_replacement(url.replace("signature=refreshed-secret", "file=B"));
        {
            let mut record = task.record.lock().unwrap();
            let mut previous = reqwest::Url::parse(&record.url).unwrap();
            previous.set_query(Some("file=A"));
            record.effective_url_sha256 = Some(effective_url_sha256(&previous));
        }
        transfer(&task).await.unwrap();
        assert_eq!(fs::read(task.root.join("Incoming/archive.zip")).unwrap(), b"ABCDEFGH");
        server.join().unwrap();
        let requests = requests.lock().unwrap();
        assert!(requests[0].to_ascii_lowercase().contains("\r\nrange: bytes=4-"));
        assert!(!requests[1].to_ascii_lowercase().contains("\r\nrange:"));
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn refreshed_link_resumes_when_final_url_and_validator_match() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 206 Partial Content\r\nContent-Type: application/zip\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\n5678".to_vec(),
        ]);
        let task = pending_replacement(url.clone());
        tokio::time::timeout(Duration::from_secs(15), transfer(&task))
            .await
            .unwrap()
            .unwrap();
        server.join().unwrap();
        assert_eq!(
            fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
            b"12345678"
        );
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].starts_with("GET /archive.zip?signature=refreshed-secret HTTP/1.1\r\n"));
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("\r\nrange: bytes=4-\r\n"));
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("\r\nif-range: \"fixture-v1\"\r\n"));
        let record = task.record.lock().unwrap();
        assert_eq!(record.status.state, "completed");
        assert!(!record.replacement_pending);
        assert_eq!(
            record.effective_object_url.as_deref(),
            Some(object_url(&reqwest::Url::parse(&url).unwrap()).as_str())
        );
        drop(record);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn refreshed_object_mismatches_retry_a_complete_file_without_mixing_bytes() {
        for case in [
            "path",
            "origin",
            "etag",
            "missing-etag",
            "total",
            "range",
            "length",
        ] {
            let etag = match case {
                "etag" => "ETag: \"fixture-v2\"\r\n",
                "missing-etag" => "",
                _ => "ETag: \"fixture-v1\"\r\n",
            };
            let range = match case {
                "total" => "bytes 4-6/7",
                "range" => "bytes 3-6/8",
                _ => "bytes 4-7/8",
            };
            let length = if case == "length" { 3 } else { 4 };
            let partial_response = format!("HTTP/1.1 206 Partial Content\r\nContent-Range: {range}\r\nContent-Length: {length}\r\n{etag}Connection: close\r\n\r\nBBBB");
            let (url, requests, server) = replacement_server(vec![
                partial_response.into_bytes(),
                b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"fixture-v2\"\r\nConnection: close\r\n\r\nABCDEFGH".to_vec(),
            ]);
            let task = pending_replacement(url);
            if case == "path" {
                let mut record = task.record.lock().unwrap();
                record.effective_object_url = Some(
                    record
                        .effective_object_url
                        .as_ref()
                        .unwrap()
                        .replace("archive.zip", "old.zip"),
                );
            } else if case == "origin" {
                task.record.lock().unwrap().effective_object_url =
                    Some("http://127.0.0.1:1/archive.zip".into());
            }
            tokio::time::timeout(Duration::from_secs(15), transfer(&task))
                .await
                .unwrap()
                .unwrap();
            server.join().unwrap();
            assert_eq!(
                fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
                b"ABCDEFGH",
                "{case}"
            );
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 2, "{case}");
            assert!(
                requests[0]
                    .to_ascii_lowercase()
                    .contains("\r\nrange: bytes=4-\r\n"),
                "{case}"
            );
            assert!(
                !requests[1].to_ascii_lowercase().contains("\r\nrange:"),
                "{case}"
            );
            assert!(
                !requests[1].to_ascii_lowercase().contains("\r\nif-range:"),
                "{case}"
            );
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn refreshed_legacy_or_weak_identity_restarts_instead_of_sending_a_range() {
        for case in ["legacy", "missing-url-hash", "weak-etag", "no-etag", "unknown-total"] {
            let (url, requests, server) = replacement_server(vec![
                b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"fixture-v2\"\r\nConnection: close\r\n\r\nABCDEFGH".to_vec(),
            ]);
            let task = pending_replacement(url);
            {
                let mut record = task.record.lock().unwrap();
                match case {
                    "legacy" => record.effective_object_url = None,
                    "missing-url-hash" => record.effective_url_sha256 = None,
                    "weak-etag" => record.etag = Some("W/\"fixture-v1\"".into()),
                    "no-etag" => record.etag = None,
                    "unknown-total" => record.status.total_bytes = 0,
                    _ => unreachable!(),
                }
            }
            tokio::time::timeout(Duration::from_secs(15), transfer(&task))
                .await
                .unwrap()
                .unwrap();
            server.join().unwrap();
            assert_eq!(
                fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
                b"ABCDEFGH",
                "{case}"
            );
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 1, "{case}");
            assert!(
                !requests[0].to_ascii_lowercase().contains("\r\nrange:"),
                "{case}"
            );
            assert!(
                !requests[0].to_ascii_lowercase().contains("\r\nif-range:"),
                "{case}"
            );
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn failed_refreshed_complete_response_keeps_the_old_partial_and_identity() {
        for response in [
            b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
            b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>".as_slice(),
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\nConnection: close\r\n\r\nXYZ".as_slice(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n".as_slice(),
            b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */3\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
            b"HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 3\r\nConnection: close\r\n\r\nXYZ".as_slice(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 68719476737\r\nConnection: close\r\n\r\n".as_slice(),
        ] {
            let (url, requests, server) = replacement_server(vec![
                b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"changed\"\r\nConnection: close\r\n\r\nBBBB".to_vec(),
                response.to_vec(),
            ]);
            let task = pending_replacement(url);
            let original = serde_json::to_value(task.record.lock().unwrap().clone()).unwrap();
            let error = tokio::time::timeout(Duration::from_secs(15), transfer(&task))
                .await.unwrap().unwrap_err();
            assert!(!error.contains("refreshed-secret"));
            server.join().unwrap();
            assert_eq!(fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(), b"1234");
            assert!(!task.root.join("Incoming/archive.zip").exists());
            assert_eq!(serde_json::to_value(task.record.lock().unwrap().clone()).unwrap(), original);
            assert_eq!(requests.lock().unwrap().len(), 2, "replacement fallback must be bounded");
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn refreshed_transport_error_omits_the_signed_query() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://{}/archive.zip?signature=refreshed-secret",
            listener.local_addr().unwrap()
        );
        drop(listener);
        let task = pending_replacement(url);
        let error = tokio::time::timeout(Duration::from_secs(15), transfer(&task))
            .await
            .unwrap()
            .unwrap_err();
        assert!(!error.contains("refreshed-secret"));
        assert!(!error.contains("?signature="));
        assert_eq!(
            fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(),
            b"1234"
        );
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn ordinary_range_fallback_keeps_the_old_partial_when_the_body_is_empty() {
        for response in [
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n"
                .as_slice(),
            b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".as_slice(),
        ] {
            let (url, requests, server) = replacement_server(vec![response.to_vec()]);
            let task = pending_replacement(url);
            task.record.lock().unwrap().replacement_pending = false;
            assert!(transfer(&task)
                .await
                .unwrap_err()
                .contains("保留原下载断点"));
            server.join().unwrap();
            assert!(requests.lock().unwrap()[0]
                .to_ascii_lowercase()
                .contains("\r\nrange: bytes=4-\r\n"));
            assert_eq!(
                fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(),
                b"1234"
            );
            assert!(!task.root.join("Incoming/archive.zip").exists());
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn ordinary_manual_resume_restarts_when_only_the_final_query_changes() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nEFGH".to_vec(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nABCDEFGH".to_vec(),
        ]);
        let task = pending_replacement(url.clone());
        {
            let mut record = task.record.lock().unwrap();
            record.replacement_pending = false;
            let mut previous = reqwest::Url::parse(&url).unwrap();
            previous.set_query(Some("object=previous-secret"));
            record.effective_object_url = Some(object_url(&previous));
            record.effective_url_sha256 = Some(effective_url_sha256(&previous));
        }
        transfer(&task).await.unwrap();
        assert_eq!(
            fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
            b"ABCDEFGH",
            "manual resume combined two query-selected objects with the same ETag and length"
        );
        server.join().unwrap();
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].to_ascii_lowercase().contains("\r\nrange: bytes=4-\r\n"));
        assert!(!requests[1].to_ascii_lowercase().contains("\r\nrange:"));
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn ordinary_manual_query_restart_failure_preserves_original_bytes_and_identity() {
        for response in [
            b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
            b"HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
            b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(),
        ] {
            let (url, requests, server) = replacement_server(vec![
                b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nEFGH".to_vec(),
                response.to_vec(),
            ]);
            let task = pending_replacement(url.clone());
            {
                let mut record = task.record.lock().unwrap();
                record.replacement_pending = false;
                let mut previous = reqwest::Url::parse(&url).unwrap();
                previous.set_query(Some("object=previous-secret"));
                record.effective_object_url = Some(object_url(&previous));
                record.effective_url_sha256 = Some(effective_url_sha256(&previous));
            }
            let before = serde_json::to_value(task.record.lock().unwrap().clone()).unwrap();
            assert!(transfer(&task).await.is_err());
            server.join().unwrap();
            assert_eq!(fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(), b"1234");
            assert!(!task.root.join("Incoming/archive.zip").exists());
            assert_eq!(serde_json::to_value(task.record.lock().unwrap().clone()).unwrap(), before);
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 2);
            assert!(requests[0].to_ascii_lowercase().contains("\r\nrange: bytes=4-\r\n"));
            assert!(!requests[1].to_ascii_lowercase().contains("\r\nrange:"));
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn ordinary_manual_matching_complete_url_keeps_its_range() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\n5678".to_vec(),
        ]);
        let task = pending_replacement(url.clone());
        {
            let mut record = task.record.lock().unwrap();
            record.replacement_pending = false;
            record.effective_url_sha256 = Some(effective_url_sha256(&reqwest::Url::parse(&url).unwrap()));
        }
        transfer(&task).await.unwrap();
        server.join().unwrap();
        assert_eq!(fs::read(task.root.join("Incoming/archive.zip")).unwrap(), b"12345678");
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].to_ascii_lowercase().contains("\r\nrange: bytes=4-\r\n"));
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn ordinary_resume_keeps_omitted_validators_in_the_saved_partial() {
        const ETAG: &str = "\"fixture-v1\"";
        const LAST_MODIFIED: &str = "Wed, 21 Oct 2015 07:28:00 GMT";
        for (etag, last_modified, if_range) in [
            (Some(ETAG), None, ETAG),
            (None, Some(LAST_MODIFIED), LAST_MODIFIED),
        ] {
            let (url, requests, server) = replacement_server(vec![
                b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-5/8\r\nContent-Length: 2\r\nConnection: close\r\n\r\n56".to_vec(),
                b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 6-7/8\r\nContent-Length: 2\r\nConnection: close\r\n\r\n78".to_vec(),
            ]);
            let task = pending_replacement(url);
            {
                let mut record = task.record.lock().unwrap();
                record.replacement_pending = false;
                record.etag = etag.map(str::to_string);
                record.last_modified = last_modified.map(str::to_string);
            }
            assert!(transfer(&task).await.unwrap_err().contains("未完整传输"));
            let id = "a".repeat(64);
            assert_eq!(fs::read(partial_path(&task.root, &id)).unwrap(), b"123456");
            let saved: Record =
                serde_json::from_slice(&fs::read(record_path(&task.root, &id)).unwrap()).unwrap();
            assert_eq!(saved.etag.as_deref(), etag);
            assert_eq!(saved.last_modified.as_deref(), last_modified);
            *task.record.lock().unwrap() = saved;

            transfer(&task).await.unwrap();
            server.join().unwrap();
            assert_eq!(
                fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
                b"12345678"
            );
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 2);
            let resumed = requests[1].to_ascii_lowercase();
            assert!(resumed.contains("\r\nrange: bytes=6-\r\n"));
            assert!(resumed.contains(&format!("\r\nif-range: {}\r\n", if_range.to_ascii_lowercase())));
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn ordinary_manual_legacy_identity_fetches_a_complete_file_without_ranging() {
        for success in [false, true] {
            let response = if success {
                b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nABCDEFGH".as_slice()
            } else {
                b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice()
            };
            let (url, requests, server) = replacement_server(vec![response.to_vec()]);
            let task = pending_replacement(url);
            {
                let mut record = task.record.lock().unwrap();
                record.replacement_pending = false;
                record.effective_url_sha256 = None;
            }
            let result = transfer(&task).await;
            server.join().unwrap();
            if success {
                result.unwrap();
                assert_eq!(fs::read(task.root.join("Incoming/archive.zip")).unwrap(), b"ABCDEFGH");
            } else {
                assert!(result.unwrap_err().contains("503"));
                assert_eq!(fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(), b"1234");
                assert!(!task.root.join("Incoming/archive.zip").exists());
            }
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert!(!requests[0].to_ascii_lowercase().contains("\r\nrange:"));
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn ordinary_manual_stopped_transfer_does_not_issue_a_request_or_touch_the_partial() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let task = pending_replacement(format!("http://{}/archive.zip", listener.local_addr().unwrap()));
        task.record.lock().unwrap().replacement_pending = false;
        task.control.store(1, Ordering::Release);
        transfer(&task).await.unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);
        assert_eq!(fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(), b"1234");
        assert!(!task.root.join("Incoming/archive.zip").exists());
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn ordinary_resume_does_not_join_two_objects_with_the_same_etag() {
        let (url, requests, server) = replacement_server(vec![
            b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 4-7/8\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nEFGH".to_vec(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nABCDEFGH".to_vec(),
        ]);
        let task = pending_replacement(url);
        {
            let mut record = task.record.lock().unwrap();
            record.replacement_pending = false;
            record.effective_object_url = Some(
                record
                    .effective_object_url
                    .as_ref()
                    .unwrap()
                    .replace("archive.zip", "previous-object.zip"),
            );
        }
        transfer(&task).await.unwrap();
        server.join().unwrap();
        assert_eq!(
            fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
            b"ABCDEFGH"
        );
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("\r\nrange: bytes=4-\r\n"));
        assert!(!requests[1].to_ascii_lowercase().contains("\r\nrange:"));
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn failed_restart_checkpoint_keeps_the_original_bytes_and_validators() {
        let (url, _, server) = replacement_server(vec![
            b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: \"new\"\r\nConnection: close\r\n\r\nABCDEFGH".to_vec(),
        ]);
        let task = pending_replacement(url);
        let before = serde_json::to_value(task.record.lock().unwrap().clone()).unwrap();
        fs::create_dir(record_path(&task.root, &"a".repeat(64))).unwrap();
        assert!(transfer(&task).await.is_err());
        server.join().unwrap();
        assert_eq!(
            fs::read(partial_path(&task.root, &"a".repeat(64))).unwrap(),
            b"1234"
        );
        assert_eq!(
            serde_json::to_value(task.record.lock().unwrap().clone()).unwrap(),
            before
        );
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn obsolete_range_retries_one_complete_request_without_losing_partial_on_failure() {
        for (response, expected) in [
            (b"HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: 3\r\nETag: \"fixture-v2\"\r\nConnection: close\r\n\r\nXYZ".as_slice(), Some(b"XYZ".as_slice())),
            (b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(), None),
            (b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>".as_slice(), None),
            (b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */3\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(), None),
            (b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\nConnection: close\r\n\r\nXYZ".as_slice(), None),
            (b"HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 3\r\nConnection: close\r\n\r\nXYZ".as_slice(), None),
            (b"HTTP/1.1 200 OK\r\nContent-Length: 68719476737\r\nConnection: close\r\n\r\n".as_slice(), None),
            (b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(), None),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let url = format!("http://{}/archive.zip", listener.local_addr().unwrap());
            let requests = Arc::new(Mutex::new(Vec::new()));
            let captured = requests.clone();
            let server = std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(10);
                for reply in [b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */3\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".as_slice(), response] {
                    let mut socket = loop {
                        match listener.accept() {
                            Ok((socket, _)) => break socket,
                            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => {
                                std::thread::sleep(Duration::from_millis(5));
                            }
                            Err(error) => panic!("fixture HTTP accept failed: {error}"),
                        }
                    };
                    socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                    socket.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
                    captured.lock().unwrap().push(read_http_request(&mut socket));
                    socket.write_all(reply).unwrap();
                }
            });
            let task = fixture(url, 0);
            seed_ordinary_range_identity(&task);
            {
                let mut record = task.record.lock().unwrap();
                record.etag = Some("\"fixture-v1\"".into());
                record.status.total_bytes = 8;
                record.status.completed_bytes = 4;
            }
            let part = partial_path(&task.root, &"a".repeat(64));
            fs::write(&part, b"keep").unwrap();
            let result = tokio::time::timeout(Duration::from_secs(15), transfer(&task))
                .await.expect("fixture transfer exceeded deadline");
            if let Some(expected) = expected {
                result.unwrap();
                assert_eq!(snapshot(&task).unwrap().state, "completed");
                assert_eq!(fs::read(task.root.join("Incoming/archive.zip")).unwrap(), expected);
            } else {
                assert!(result.is_err());
                assert_eq!(fs::read(&part).unwrap(), b"keep");
                assert!(!task.root.join("Incoming/archive.zip").exists());
            }
            server.join().unwrap();
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 2, "416 fallback must not loop");
            let ranged = requests[0].to_ascii_lowercase();
            let complete = requests[1].to_ascii_lowercase();
            assert!(ranged.contains("\r\nrange: bytes=4-\r\n"));
            assert!(ranged.contains("\r\nif-range: \"fixture-v1\"\r\n"));
            assert!(!complete.contains("\r\nrange:"));
            assert!(!complete.contains("\r\nif-range:"));
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[tokio::test]
    async fn sequential_downloads_reuse_a_keep_alive_connection() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/archive.zip", listener.local_addr().unwrap());
        let accepts = Arc::new(AtomicU64::new(0));
        let accepted = accepts.clone();
        let server = std::thread::spawn(move || {
            let mut socket = accept_http_connection(&listener);
            accepted.fetch_add(1, Ordering::Relaxed);
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            socket
                .set_write_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            for _ in 0..2 {
                let request = read_http_request(&mut socket);
                assert!(request.starts_with("GET /archive.zip HTTP/1.1\r\n"));
                assert!(request
                    .to_ascii_lowercase()
                    .contains("accept-encoding: identity"));
                socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: 8\r\nETag: \"fixture-v1\"\r\nConnection: keep-alive\r\n\r\n12345678").unwrap();
                socket.flush().unwrap();
            }
        });
        let first = fixture(url.clone(), 0);
        let second = fixture(url, 0);
        for task in [&first, &second] {
            tokio::time::timeout(Duration::from_secs(15), transfer(task))
                .await
                .expect("fixture transfer exceeded deadline")
                .unwrap();
            assert_eq!(
                fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
                b"12345678"
            );
        }
        server.join().unwrap();
        assert_eq!(accepts.load(Ordering::Relaxed), 1);
        fs::remove_dir_all(&first.root).unwrap();
        fs::remove_dir_all(&second.root).unwrap();
    }

    #[tokio::test]
    async fn healthy_stream_can_outlast_metadata_total_timeout() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/archive.zip", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut socket = accept_http_connection(&listener);
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            socket
                .set_write_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            read_http_request(&mut socket);
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: 4\r\nETag: \"fixture-v1\"\r\nConnection: close\r\n\r\nA").unwrap();
            socket.flush().unwrap();
            for byte in [b'B', b'C', b'D'] {
                // Each read stays below 45s, but the full healthy transfer
                // exceeds the API client's 35s total request timeout.
                std::thread::sleep(Duration::from_secs(12));
                socket.write_all(&[byte]).unwrap();
                socket.flush().unwrap();
            }
        });
        let task = fixture(url, 0);
        let began = Instant::now();
        tokio::time::timeout(Duration::from_secs(90), transfer(&task))
            .await
            .expect("slow streaming fixture exceeded deadline")
            .unwrap();
        assert!(began.elapsed() >= Duration::from_secs(35));
        assert_eq!(snapshot(&task).unwrap().state, "completed");
        assert_eq!(
            fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
            b"ABCD"
        );
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn encoded_response_does_not_destroy_existing_partial_or_publish_compressed_bytes() {
        let (url, server) = raw_http_server(b"HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 8\r\nConnection: close\r\n\r\nABCDEFGH");
        let task = fixture(url, 0);
        let part = partial_path(&task.root, &"a".repeat(64));
        fs::write(&part, b"keep partial").unwrap();
        let error = transfer(&task).await.unwrap_err();
        assert!(error.contains("identity"));
        assert_eq!(fs::read(&part).unwrap(), b"keep partial");
        assert!(!task.root.join("Incoming/archive.zip").exists());
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn a_late_pause_cannot_revoke_an_already_requested_cancel() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        task.running.store(false, Ordering::Release);
        let partial = partial_path(&task.root, &"a".repeat(64));
        fs::write(&partial, b"temporary bytes").unwrap();
        assert_eq!(
            stop_task(task.clone(), true).await.unwrap().state,
            "cancelled"
        );
        assert_eq!(
            stop_task(task.clone(), false).await.unwrap().state,
            "cancelled"
        );
        assert_eq!(task.control.load(Ordering::Acquire), 2);
        assert!(!partial.exists());
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn launch_state_and_pause_are_serialized_before_a_worker_becomes_visible() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        task.running.store(false, Ordering::Release);
        task.control.store(1, Ordering::Release);
        task.record.lock().unwrap().status.state = "paused".into();
        let held_record = task.record.lock().unwrap();
        let launching = task.clone();
        let (attempting, attempted) = std::sync::mpsc::channel();
        let launch_thread = std::thread::spawn(move || {
            attempting.send(()).unwrap();
            prepare_launch(
                &launching,
                Some(
                    checked_replacement_url("https://example.org/archive.zip?signature=new")
                        .unwrap(),
                ),
            )
        });
        attempted.recv_timeout(Duration::from_secs(1)).unwrap();
        // While another operation owns the record, no half-initialized worker
        // may be exposed to pause/cancel (the old ordering set running first).
        std::thread::sleep(Duration::from_millis(30));
        assert!(!task.running.load(Ordering::Acquire));
        assert_eq!(task.control.load(Ordering::Acquire), 1);
        drop(held_record);
        assert_eq!(launch_thread.join().unwrap().unwrap().state, "downloading");
        let worker = task.clone();
        let stopped = tokio::spawn(async move {
            assert!(until_stopped(&worker, std::future::pending::<()>())
                .await
                .is_none());
            worker.running.store(false, Ordering::Release);
        });
        assert_eq!(
            stop_task(task.clone(), false).await.unwrap().state,
            "paused"
        );
        stopped.await.unwrap();
        assert_eq!(task.control.load(Ordering::Acquire), 1);
        assert!(!task.running.load(Ordering::Acquire));
        let record = task.record.lock().unwrap();
        assert_eq!(record.url, "https://example.org/archive.zip?signature=new");
        assert!(record.replacement_pending);
        assert_eq!(record.status.state, "paused");
        drop(record);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn replacement_launch_persists_the_existing_task_without_discarding_its_partial() {
        for state in ["paused", "failed"] {
            let task = fixture("https://example.org/archive.zip?signature=old".into(), 0);
            task.running.store(false, Ordering::Release);
            task.control.store(1, Ordering::Release);
            task.record.lock().unwrap().status.state = state.into();
            fs::write(partial_path(&task.root, &"a".repeat(64)), b"1234").unwrap();
            let status = prepare_launch(
                &task,
                Some(
                    checked_replacement_url("https://example.org/archive.zip?signature=new")
                        .unwrap(),
                ),
            )
            .unwrap();
            assert_eq!(status.engine_task_id, "a".repeat(64));
            assert_eq!(status.state, "downloading");
            assert!(task.running.load(Ordering::Acquire));
            assert_eq!(task.control.load(Ordering::Acquire), 0);
            let saved: Record = serde_json::from_slice(
                &fs::read(record_path(&task.root, &status.engine_task_id)).unwrap(),
            )
            .unwrap();
            assert_eq!(saved.id, status.engine_task_id);
            assert_eq!(saved.url, "https://example.org/archive.zip?signature=new");
            assert!(saved.replacement_pending);
            assert_eq!(
                fs::read(partial_path(&task.root, &saved.id)).unwrap(),
                b"1234"
            );
            task.running.store(false, Ordering::Release);
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[test]
    fn running_cancelled_and_completed_tasks_do_not_accept_a_replacement() {
        for state in ["downloading", "cancelled", "completed"] {
            let task = fixture("https://example.org/archive.zip?signature=old".into(), 0);
            task.running
                .store(state == "downloading", Ordering::Release);
            task.control
                .store(if state == "cancelled" { 2 } else { 0 }, Ordering::Release);
            task.record.lock().unwrap().status.state = state.into();
            let original = serde_json::to_value(task.record.lock().unwrap().clone()).unwrap();
            let replacement = Some(
                checked_replacement_url("https://example.org/archive.zip?signature=new").unwrap(),
            );
            let result = if state == "completed" {
                // Returning a completed status must not spawn a new worker.
                launch(task.clone(), replacement)
            } else {
                prepare_launch(&task, replacement)
            };
            if state == "completed" {
                assert_eq!(result.unwrap().state, "completed");
                assert!(!task.running.load(Ordering::Acquire));
            } else {
                assert!(result.is_err(), "{state}");
            }
            assert_eq!(
                serde_json::to_value(task.record.lock().unwrap().clone()).unwrap(),
                original
            );
            assert!(!record_path(&task.root, &"a".repeat(64)).exists());
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[test]
    fn failed_replacement_persist_rolls_back_url_state_and_control() {
        let task = fixture("https://example.org/archive.zip?signature=old".into(), 0);
        task.running.store(false, Ordering::Release);
        task.control.store(1, Ordering::Release);
        task.record.lock().unwrap().status.state = "paused".into();
        let original = serde_json::to_value(task.record.lock().unwrap().clone()).unwrap();
        // A directory at the record path reliably refuses persistence on both
        // Windows and Unix, without changing filesystem permissions globally.
        fs::create_dir(record_path(&task.root, &"a".repeat(64))).unwrap();
        assert!(prepare_launch(
            &task,
            Some(checked_replacement_url("https://example.org/archive.zip?signature=new").unwrap())
        )
        .is_err());
        assert_eq!(
            serde_json::to_value(task.record.lock().unwrap().clone()).unwrap(),
            original
        );
        assert!(!task.running.load(Ordering::Acquire));
        assert_eq!(task.control.load(Ordering::Acquire), 1);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn cancellation_does_not_delete_partial_or_publish_control_when_save_fails() {
        for running in [false, true] {
            let task = fixture("https://example.org/archive.zip".into(), 0);
            task.running.store(running, Ordering::Release);
            let id = "a".repeat(64);
            let part = partial_path(&task.root, &id);
            fs::write(&part, b"partial").unwrap();
            fs::create_dir(record_path(&task.root, &id)).unwrap();
            let before = serde_json::to_value(snapshot(&task).unwrap()).unwrap();
            assert!(stop_task(task.clone(), true).await.is_err());
            assert_eq!(task.control.load(Ordering::Acquire), 0);
            assert_eq!(
                serde_json::to_value(snapshot(&task).unwrap()).unwrap(),
                before
            );
            assert_eq!(fs::read(&part).unwrap(), b"partial");
            fs::remove_dir_all(&task.root).unwrap();
        }
    }

    #[test]
    fn renewed_r2_credentials_preserve_only_the_same_object_and_query() {
        let url = reqwest::Url::parse("https://bucket.account.r2.cloudflarestorage.com/file?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=old&versionId=A%26B&X-Amz-Signature=first").unwrap();
        let task = fixture(url.to_string(), 0);
        let mut record = task.record.lock().unwrap();
        record.effective_url_sha256 = Some(effective_url_sha256(&url));
        record.r2_object_sha256 = r2_object_sha256(&url);
        assert!(record.r2_object_sha256.is_some());
        let renewed = reqwest::Url::parse(&url.as_str().replace("=old", "=new").replace("=first", "=second")).unwrap();
        assert!(!same_resume_object(&record, &renewed));
        record.replacement_pending = true;
        assert!(same_resume_object(&record, &renewed));
        for (from, to) in [("A%26B", "A&B"), ("versionId=A%26B", "versionId=B"), ("/file?", "/other?"), ("bucket.account", "other.account")] {
            let different = reqwest::Url::parse(&renewed.as_str().replace(from, to)).unwrap();
            assert!(!same_resume_object(&record, &different));
        }
        record.r2_object_sha256 = None;
        assert!(!same_resume_object(&record, &renewed));
        assert!(same_resume_object(&record, &url));
        assert!(r2_object_sha256(&reqwest::Url::parse("https://example.org/file?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=new").unwrap()).is_none());
        drop(record);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn legacy_records_default_to_an_unverified_object_identity() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let mut record = task.record.lock().unwrap().clone();
        let url = reqwest::Url::parse("https://example.org/archive.zip?signature=old").unwrap();
        record.effective_object_url = Some(object_url(&url));
        record.effective_url_sha256 = Some(effective_url_sha256(&url));
        record.replacement_pending = true;
        let mut legacy = serde_json::to_value(record).unwrap();
        legacy.as_object_mut().unwrap().remove("effectiveUrlSha256");
        let previous: Record = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(previous.effective_object_url, Some(object_url(&url)));
        assert!(previous.effective_url_sha256.is_none());
        assert!(previous.replacement_pending);
        legacy.as_object_mut().unwrap().remove("effectiveObjectUrl");
        legacy.as_object_mut().unwrap().remove("replacementPending");
        let restored: Record = serde_json::from_value(legacy).unwrap();
        assert!(restored.effective_object_url.is_none());
        assert!(!restored.replacement_pending);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn replacement_urls_and_strong_etags_are_checked_without_exposing_secrets() {
        assert!(
            checked_replacement_url("https://cdn.example.org/book.epub?signature=secret").is_ok()
        );
        let too_long = format!("https://cdn.example.org/?signature={}", "s".repeat(16_384));
        for url in [
            "http://cdn.example.org/book.epub?signature=secret",
            "https://user:secret@cdn.example.org/book.epub",
            "https://localhost/book.epub?signature=secret",
            "https://127.0.0.1/book.epub?signature=secret",
            "https://10.0.0.1/book.epub?signature=secret",
            "https://192.168.1.1/book.epub?signature=secret",
            "https://[::1]/book.epub?signature=secret",
            "https://cdn.example.org/book.epub?signature=secret#page=1",
            "not a url?signature=secret",
            too_long.as_str(),
        ] {
            let error = checked_replacement_url(url).unwrap_err();
            assert!(!error.contains("secret"));
            assert!(!error.contains(url));
        }
        assert_eq!(strong_etag(Some("\"fixture-v1\"")), Some("\"fixture-v1\""));
        assert_eq!(strong_etag(Some("\"\"")), Some("\"\""));
        for etag in [
            "W/\"weak\"",
            "plain",
            "\"has space\"",
            "\"has\"quote\"",
            "\"has\nnewline\"",
            "\"",
        ] {
            assert!(strong_etag(Some(etag)).is_none(), "{etag:?}");
        }
    }

    fn spawn_transfer(task: Arc<Task>) -> tokio::task::JoinHandle<Result<(), String>> {
        tokio::spawn(async move {
            let result = transfer(&task).await;
            task.running.store(false, Ordering::Release);
            result
        })
    }

    #[cfg(any(unix, windows))]
    #[tokio::test]
    async fn private_root_alias_download_publishes_to_canonical_path() {
        let (url, _, server) = http_server(vec![6; 16], 16, false);
        let fixture_task = fixture(url, 0);
        let alias = fixture_task.root.with_extension("profile-alias");
        directory_alias(&fixture_task.root, &alias);
        let mut record = fixture_task.record.lock().unwrap().clone();
        record.directory = alias.join("Incoming").to_string_lossy().into_owned();
        normalize_record_destination(&alias, &mut record).unwrap();
        let task = Task {
            root: alias.clone(),
            record: Mutex::new(record),
            control: AtomicU8::new(0),
            running: AtomicBool::new(true),
            changed: tokio::sync::Notify::new(),
        };
        transfer(&task).await.unwrap();
        let target = fixture_task.root.join("Incoming/archive.zip");
        assert_eq!(fs::read(&target).unwrap(), vec![6; 16]);
        let status = snapshot(&task).unwrap();
        assert_eq!(status.state, "completed");
        assert_eq!(status.files, vec![target.to_string_lossy().into_owned()]);
        assert_eq!(
            status.directory.as_deref(),
            target.parent().unwrap().to_str()
        );
        server.join().unwrap();
        remove_directory_alias(&alias);
        fs::remove_dir_all(&fixture_task.root).unwrap();
    }

    async fn wait_for_partial(task: &Task) {
        let path = partial_path(&task.root, &"a".repeat(64));
        tokio::time::timeout(Duration::from_secs(3), async {
            while !fs::metadata(&path).is_ok_and(|metadata| metadata.len() > 0) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the mock source never produced a partial file");
    }

    #[tokio::test]
    async fn paused_stalled_response_releases_worker_without_publishing() {
        let (url, release, server) = http_server(vec![5; 8], 128, true);
        let task = fixture(url, 0);
        let worker = spawn_transfer(task.clone());
        wait_for_partial(&task).await;
        let began = Instant::now();
        assert_eq!(
            stop_task(task.clone(), false).await.unwrap().state,
            "paused"
        );
        assert!(
            began.elapsed() < Duration::from_secs(1),
            "pause waited for the read timeout"
        );
        worker.await.unwrap().unwrap();
        assert!(!task.root.join("Incoming/archive.zip").exists());
        assert!(
            fs::metadata(partial_path(&task.root, &"a".repeat(64)))
                .unwrap()
                .len()
                > 0
        );
        let _ = release.send(());
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn paused_throttle_sleep_is_interruptible_and_never_publishes_partial() {
        let (url, _, server) = http_server(vec![7; 8192], 8192, false);
        let task = fixture(url, 1);
        let worker = spawn_transfer(task.clone());
        wait_for_partial(&task).await;
        let began = Instant::now();
        assert_eq!(
            stop_task(task.clone(), false).await.unwrap().state,
            "paused"
        );
        assert!(began.elapsed() < Duration::from_secs(1));
        worker.await.unwrap().unwrap();
        assert!(!task.root.join("Incoming/archive.zip").exists());
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn throttled_download_obeys_full_wait_before_completion() {
        let (url, _, server) = http_server(vec![4; 8], 8, false);
        let task = fixture(url, 16);
        let began = Instant::now();
        transfer(&task).await.unwrap();
        assert!(began.elapsed() >= Duration::from_millis(450));
        assert_eq!(snapshot(&task).unwrap().state, "completed");
        assert_eq!(
            fs::read(task.root.join("Incoming/archive.zip")).unwrap(),
            vec![4; 8]
        );
        server.join().unwrap();
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn publication_recovery_proves_ownership_and_rejects_unrelated_target() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let mut record = task.record.lock().unwrap();
        record.status.stage = "checking".into();
        record.status.total_bytes = 8;
        record.status.completed_bytes = 8;
        let part = partial_path(&task.root, &record.id);
        let target = destination(&task.root, &record).unwrap();
        fs::write(&part, b"complete").unwrap();
        fs::write(&target, b"personal").unwrap();
        assert!(recover_publication(&task.root, &mut record).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"personal");
        fs::remove_file(&target).unwrap();
        fs::hard_link(&part, &target).unwrap();
        assert!(recover_publication(&task.root, &mut record).unwrap());
        assert_eq!(record.status.state, "completed");
        assert_eq!(fs::read(&target).unwrap(), b"complete");
        assert!(!part.exists());
        drop(record);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn completion_is_visible_only_after_the_completed_record_is_saved() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let mut record = task.record.lock().unwrap();
        record.status.stage = "checking".into();
        record.status.total_bytes = 8;
        record.status.completed_bytes = 8;
        let part = partial_path(&task.root, &record.id);
        let target = destination(&task.root, &record).unwrap();
        let journal = record_path(&task.root, &record.id);
        fs::write(&part, b"complete").unwrap();
        fs::hard_link(&part, &target).unwrap();
        fs::create_dir(&journal).unwrap();
        assert!(recover_publication(&task.root, &mut record).is_err());
        assert_eq!(record.status.stage, "checking");
        assert!(record.status.files.is_empty());
        assert_eq!(fs::read(&part).unwrap(), b"complete");
        fs::remove_dir(&journal).unwrap();
        assert!(recover_publication(&task.root, &mut record).unwrap());
        assert_eq!(record.status.state, "completed");
        assert_eq!(fs::read(&target).unwrap(), b"complete");
        drop(record);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn cancelled_publication_stays_cancelled_and_completed_orphans_are_proven_before_cleanup() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let mut record = task.record.lock().unwrap();
        record.status.state = "cancelled".into();
        record.status.stage = "checking".into();
        record.status.total_bytes = 8;
        record.status.completed_bytes = 8;
        let part = partial_path(&task.root, &record.id);
        let target = destination(&task.root, &record).unwrap();
        fs::write(&part, b"complete").unwrap();
        assert!(!recover_publication(&task.root, &mut record).unwrap());
        assert!(!target.exists());
        assert_eq!(record.status.state, "cancelled");
        record.status.state = "completed".into();
        record.status.stage = "completed".into();
        fs::hard_link(&part, &target).unwrap();
        assert!(cleanup_completed_partial(&task.root, &record).unwrap());
        assert!(!part.exists());
        assert_eq!(fs::read(&target).unwrap(), b"complete");
        fs::write(&part, b"personal").unwrap();
        assert!(!cleanup_completed_partial(&task.root, &record).unwrap());
        assert_eq!(fs::read(&part).unwrap(), b"personal");
        drop(record);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[tokio::test]
    async fn completed_status_survives_late_stop_and_omits_nullable_error() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        task.record.lock().unwrap().status.state = "completed".into();
        task.running.store(false, Ordering::Release);
        let status = stop_task(task.clone(), true).await.unwrap();
        assert_eq!(status.state, "completed");
        assert_eq!(task.control.load(Ordering::Acquire), 0);
        assert!(serde_json::to_value(status).unwrap().get("error").is_none());
        fs::remove_dir_all(&task.root).unwrap();
    }
    #[test]
    #[cfg(target_os = "android")]
    fn android_rename_publication_recovers_after_part_name_is_consumed() {
        let task = fixture("https://example.org/archive.zip".into(), 0);
        let mut record = task.record.lock().unwrap();
        record.status.stage = "checking".into();
        record.status.total_bytes = 8;
        record.status.completed_bytes = 8;
        let part = partial_path(&task.root, &record.id);
        let target = destination(&task.root, &record).unwrap();
        fs::write(&part, b"complete").unwrap();
        record.publication_identity = Some(publication_identity(&part).unwrap());
        persist(&task.root, &record).unwrap();
        safe_fs::publish_no_replace(&part, &target).unwrap();
        assert!(!part.exists());
        assert!(recover_publication(&task.root, &mut record).unwrap());
        assert_eq!(record.status.state, "completed");
        assert_eq!(fs::read(&target).unwrap(), b"complete");
        drop(record);
        fs::remove_dir_all(&task.root).unwrap();
    }

    #[test]
    fn resume_ranges_reject_invalid_lengths_and_offsets() {
        assert_eq!(parse_range("bytes 100-199/200").unwrap(), (100, 199, 200));
        for range in [
            "bytes 0-200/200",
            "bytes 200-100/300",
            "bytes 0-1/*",
            "items 0-1/2",
            "bytes -1-2/3",
        ] {
            assert!(parse_range(range).is_err());
        }
    }
    #[test]
    fn output_names_and_headers_cannot_escape_private_storage() {
        for name in [
            "../test.zip",
            "test/file.zip",
            "test\\file.zip",
            ".http-tasks",
            "a:b",
            "",
            ".",
            "..",
        ] {
            assert!(valid_filename(name).is_err());
        }
        assert!(valid_filename("无职转生 第01卷.zip").is_ok());
        assert!(headers(Some(HashMap::from([("Host".into(), "localhost".into())]))).is_err());
        assert!(headers(Some(HashMap::from([(
            "referer".into(),
            "http://127.0.0.1/".into()
        )])))
        .is_err());
    }
}
