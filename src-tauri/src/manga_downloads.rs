use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore, SemaphorePermit};
use tokio::task::JoinSet;

pub const CHAPTER_CONCURRENCY: usize = 4;
const HOST_CONCURRENCY: usize = 4;
const TOTAL_CONCURRENCY: usize = 8;
const CANCELLED: &str = "漫画任务已取消";

type ActiveTasks = Mutex<HashMap<String, Arc<watch::Sender<bool>>>>;
static ACTIVE: OnceLock<ActiveTasks> = OnceLock::new();
static HOST_LIMITS: OnceLock<Mutex<HashMap<String, Weak<Semaphore>>>> = OnceLock::new();
static PAGE_LIMIT: Semaphore = Semaphore::const_new(TOTAL_CONCURRENCY);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub temp_directory: String,
    pub completed: usize,
    pub total: usize,
}

fn active() -> &'static ActiveTasks {
    ACTIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub struct ActiveDownload {
    key: String,
    cancelled: Arc<watch::Sender<bool>>,
}

impl ActiveDownload {
    pub fn start(temp_directory: &str) -> Result<Self, String> {
        let mut active = active().lock().map_err(|_| "漫画下载状态不可用")?;
        if active.contains_key(temp_directory) {
            return Err("该漫画临时目录已有下载任务".into());
        }
        let (cancelled, _) = watch::channel(false);
        let cancelled = Arc::new(cancelled);
        active.insert(temp_directory.to_string(), cancelled.clone());
        Ok(Self {
            key: temp_directory.to_string(),
            cancelled,
        })
    }

    pub fn check(&self) -> Result<(), String> {
        if *self.cancelled.borrow() {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }

    pub async fn until_cancelled<T>(
        &self,
        work: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let mut cancelled = self.cancelled.subscribe();
        tokio::select! {
            biased;
            _ = cancelled.wait_for(|requested| *requested) => Err(CANCELLED.into()),
            result = work => result,
        }
    }
}

impl Drop for ActiveDownload {
    fn drop(&mut self) {
        if let Ok(mut active) = active().lock() {
            if active
                .get(&self.key)
                .is_some_and(|value| Arc::ptr_eq(value, &self.cancelled))
            {
                active.remove(&self.key);
            }
        }
    }
}

#[tauri::command]
pub fn cancel_manga_download(temp_directory: String) -> Result<(), String> {
    if let Some(cancelled) = active()
        .lock()
        .map_err(|_| "漫画下载状态不可用")?
        .get(&temp_directory)
    {
        cancelled.send_replace(true);
    }
    Ok(())
}

pub async fn acquire_page(
    host: &str,
    exclusive_host: bool,
) -> Result<(OwnedSemaphorePermit, SemaphorePermit<'static>), String> {
    let host_limit = {
        let mut hosts = HOST_LIMITS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "漫画下载并发状态不可用")?;
        hosts.retain(|_, limit| limit.strong_count() > 0);
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        let slot = hosts.entry(host).or_default();
        match slot.upgrade() {
            Some(limit) => limit,
            None => {
                let limit = Arc::new(Semaphore::new(HOST_CONCURRENCY));
                *slot = Arc::downgrade(&limit);
                limit
            }
        }
    };
    let count = if exclusive_host {
        HOST_CONCURRENCY as u32
    } else {
        1
    };
    let host_permit = host_limit
        .acquire_many_owned(count)
        .await
        .map_err(|_| "漫画来源并发状态不可用")?;
    let page_permit = PAGE_LIMIT
        .acquire()
        .await
        .map_err(|_| "漫画下载并发状态不可用")?;
    Ok((host_permit, page_permit))
}

pub async fn download_pages<Url, Data, Saved, Fetch, FetchFuture>(
    urls: Vec<Url>,
    concurrency: usize,
    mut fetch: Fetch,
    mut save: impl FnMut(usize, Data) -> Result<Saved, String>,
) -> Result<Vec<Saved>, String>
where
    Fetch: FnMut(usize, Url) -> FetchFuture,
    FetchFuture: Future<Output = Result<Data, String>> + Send + 'static,
    Data: Send + 'static,
{
    let mut pending = urls.into_iter().enumerate();
    let mut workers = JoinSet::new();
    let mut ordered = BTreeMap::new();
    // Only the coordinator writes files. Dropping the set aborts outstanding
    // HTTP work without racing the caller's temporary-directory cleanup.
    loop {
        for _ in workers.len()..concurrency.max(1) {
            let Some((index, url)) = pending.next() else {
                break;
            };
            let fetch_page = fetch(index, url);
            workers.spawn(async move { fetch_page.await.map(|page| (index, page)) });
        }
        let Some(downloaded) = workers.join_next().await else {
            break;
        };
        let (index, page) =
            downloaded.map_err(|error| format!("漫画图片下载任务异常：{error}"))??;
        ordered.insert(index, save(index, page)?);
    }
    Ok(ordered.into_values().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::ready;
    use std::time::Duration;

    #[tokio::test]
    async fn request_limits_are_shared_by_host_and_include_buffered_pages() {
        let mut held = Vec::new();
        for _ in 0..HOST_CONCURRENCY {
            held.push(acquire_page("one.invalid", false).await.unwrap());
        }
        tokio::select! {
            biased;
            _ = acquire_page("ONE.invalid.", false) => panic!("same host exceeded its limit"),
            _ = ready(()) => {}
        }
        for _ in HOST_CONCURRENCY..TOTAL_CONCURRENCY {
            held.push(acquire_page("two.invalid", false).await.unwrap());
        }

        let (host, buffered) = held.pop().unwrap();
        drop(host);
        let waiting = acquire_page("three.invalid", false);
        tokio::pin!(waiting);
        tokio::select! {
            biased;
            _ = &mut waiting => panic!("buffered page freed its global slot before being saved"),
            _ = ready(()) => {}
        }
        drop(buffered);
        drop(
            tokio::time::timeout(Duration::from_secs(3), waiting)
                .await
                .unwrap()
                .unwrap(),
        );
        drop(held);

        let first = acquire_page("one.invalid", false).await.unwrap();
        let retry = acquire_page("one.invalid", true);
        tokio::pin!(retry);
        tokio::select! {
            biased;
            _ = &mut retry => panic!("exclusive retry started during a normal request"),
            _ = ready(()) => {}
        }
        drop(first);
        let _retry = tokio::time::timeout(Duration::from_secs(3), retry)
            .await
            .unwrap()
            .unwrap();
        tokio::select! {
            biased;
            _ = acquire_page("one.invalid", false) => panic!("normal request overlapped an exclusive retry"),
            _ = ready(()) => {}
        }
        let _other_host = acquire_page("two.invalid", false).await.unwrap();
    }

    #[test]
    fn cancellation_only_marks_the_matching_active_task_and_does_not_touch_files() {
        let directory = std::env::temp_dir().join(format!(
            "acgn-manga-cancel-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(directory.join("keep.txt"), b"keep").unwrap();
        let key = directory.to_string_lossy().into_owned();
        cancel_manga_download(key.clone()).unwrap();
        assert!(directory.join("keep.txt").exists());
        let download = ActiveDownload::start(&key).unwrap();
        assert!(ActiveDownload::start(&key).is_err());
        cancel_manga_download(format!("{key}-unknown")).unwrap();
        assert!(download.check().is_ok());
        cancel_manga_download(key.clone()).unwrap();
        assert_eq!(download.check().unwrap_err(), "漫画任务已取消");
        assert!(directory.join("keep.txt").exists());
        drop(download);
        let next = ActiveDownload::start(&key).unwrap();
        assert!(next.check().is_ok());
        drop(next);
        std::fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn cancelled_task_cleanup_only_removes_its_owned_temporary_directory() {
        let root = std::env::temp_dir().join(format!(
            "acgn-manga-owned-cancel-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("keep.txt"), b"keep").unwrap();
        let path = root.join("chapter");
        let key = path.to_string_lossy().into_owned();
        {
            let download = ActiveDownload::start(&key).unwrap();
            let _temporary =
                crate::safe_fs::MangaTempGuard::create(root.to_str().unwrap(), &key).unwrap();
            std::fs::write(path.join("page-0001.jpg"), b"downloaded page").unwrap();
            cancel_manga_download(key).unwrap();
            assert!(download.check().is_err());
        }
        assert!(!path.exists());
        assert_eq!(std::fs::read(root.join("keep.txt")).unwrap(), b"keep");
        std::fs::remove_dir_all(root).unwrap();
    }
}
