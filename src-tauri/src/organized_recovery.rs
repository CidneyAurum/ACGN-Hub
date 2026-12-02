//! Recover the interval between publishing a file and registering its new path.
use crate::completed_rename::{read_file_identity, FileIdentity, ReadingRenameFingerprint};
use crate::safe_fs::{absolute_path, is_path_within, move_file_no_replace, require_child};
use crate::{prepare_organize_paths, run_blocking, OrganizeFileResponse, OrganizePaths};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqliteConnection, SqlitePool, Transaction};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const INTENT_LIMIT: usize = 2 * 1024 * 1024;
static ORGANIZATIONS: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct TaskSnapshot {
    state: String,
    directory: String,
    files_json: String,
    organized_outputs_json: String,
    final_path: Option<String>,
    updated_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Output {
    source_path: String,
    destination_path: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Intent {
    version: u8,
    task_id: String,
    expected: TaskSnapshot,
    output: Output,
    incoming_root: String,
    library_root: String,
    paths: OrganizePaths,
    original: FileIdentity,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveredOrganization {
    task_id: String,
    #[serde(flatten)]
    output: Output,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading_fingerprint: Option<ReadingRenameFingerprint>,
}

#[derive(Default, Serialize)]
pub(crate) struct OrganizedRecoveryResponse {
    recovered: Vec<RecoveredOrganization>,
    pending: usize,
    messages: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrganizedReadingHandoff {
    id: String,
    task_id: String,
    #[serde(flatten)]
    output: Output,
    reading_fingerprint: ReadingRenameFingerprint,
}

async fn initialize(pool: &SqlitePool) -> Result<(), String> {
    sqlx::query("CREATE TABLE IF NOT EXISTS organized_move_intents (task_id TEXT PRIMARY KEY NOT NULL REFERENCES download_tasks(id) ON DELETE RESTRICT, intent_json TEXT NOT NULL)")
        .execute(pool).await.map_err(database_error)?;
    sqlx::query("CREATE TABLE IF NOT EXISTS organized_reading_handoffs (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES download_tasks(id) ON DELETE CASCADE,
        source_path TEXT NOT NULL,
        destination_path TEXT NOT NULL,
        fingerprint_json TEXT NOT NULL
    )")
    .execute(pool)
    .await
    .map_err(database_error)?;
    Ok(())
}

fn database_error(error: sqlx::Error) -> String {
    format!("整理资料库操作失败：{error}")
}

async fn locked(pool: &SqlitePool) -> Result<Transaction<'static, Sqlite>, String> {
    pool.begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(database_error)
}

async fn read_task(
    connection: &mut SqliteConnection,
    task_id: &str,
) -> Result<TaskSnapshot, String> {
    let (state, directory, files_json, organized_outputs_json, final_path, updated_at) =
        sqlx::query_as::<_, (String, String, String, String, Option<String>, String)>(
            "SELECT state, directory, files_json, organized_outputs_json, final_path, updated_at FROM download_tasks WHERE id = ?",
        )
        .bind(task_id)
        .fetch_optional(connection)
        .await
        .map_err(database_error)?
        .ok_or("整理任务不存在")?;
    Ok(TaskSnapshot {
        state,
        directory,
        files_json,
        organized_outputs_json,
        final_path,
        updated_at,
    })
}

fn same_path(left: &Path, right: &Path) -> bool {
    is_path_within(left, right) && is_path_within(right, left)
}

fn registered_child(registered: &Path, source: &Path) -> bool {
    is_path_within(registered, source)
        && !source.components().skip(registered.components().count()).any(|part| {
            matches!(part, std::path::Component::Normal(name) if name.to_string_lossy().starts_with('.'))
        })
        && !source.extension().is_some_and(|ext| {
            ext.eq_ignore_ascii_case("part") || ext.eq_ignore_ascii_case("tmp")
        })
}

fn to_next_outputs(task: &TaskSnapshot, output: &Output) -> Result<String, String> {
    if task.state != "completed" {
        return Err("只允许整理已完成的下载任务".into());
    }
    let source = absolute_path(&output.source_path, "整理源文件")?;
    let destination = absolute_path(&output.destination_path, "整理目标文件")?;
    let files: Vec<String> =
        serde_json::from_str(&task.files_json).map_err(|_| "任务文件列表无效")?;
    if files.len() > 5000
        || !files.iter().any(|path| {
            absolute_path(path, "任务登记文件").is_ok_and(|registered| {
                same_path(&source, &registered) || registered_child(&registered, &source)
            })
        })
    {
        return Err("整理源文件不属于当前下载任务".into());
    }
    let mut outputs: Vec<Output> =
        serde_json::from_str(&task.organized_outputs_json).map_err(|_| "任务整理记录无效")?;
    if outputs.len() >= 5000
        || outputs.iter().any(|existing| {
            same_path(Path::new(&existing.source_path), &source)
                || same_path(Path::new(&existing.destination_path), &destination)
        })
    {
        return Err("该整理来源或目标已登记，或整理记录已达到上限".into());
    }
    outputs.push(output.clone());
    serde_json::to_string(&outputs).map_err(|error| error.to_string())
}

fn reading_file(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "cbz" | "txt" | "epub"
            )
        })
}

fn matching_reading_format(source: &Path, destination: &Path) -> bool {
    reading_file(source)
        && matches!((source.extension().and_then(|value| value.to_str()), destination.extension().and_then(|value| value.to_str())),
            (Some(left), Some(right)) if left.eq_ignore_ascii_case(right))
}

fn validate_location(declared: &str, expected: &Path, root: &Path) -> Result<bool, String> {
    let declared = absolute_path(declared, "整理文件")?;
    let parent = declared.parent().ok_or("整理文件缺少父目录")?;
    let name = declared.file_name().ok_or("整理文件缺少名称")?;
    let canonical = std::fs::canonicalize(parent)
        .map_err(|_| "整理文件父目录已不可用")?
        .join(name);
    require_child(root, &canonical, "整理文件")?;
    if !same_path(&canonical, expected) || !canonical.is_absolute() {
        return Err("整理文件的实际位置已改变".into());
    }
    match std::fs::symlink_metadata(&declared) {
        Ok(metadata)
            if metadata.is_file()
                && !metadata.file_type().is_symlink()
                && std::fs::canonicalize(&declared)
                    .is_ok_and(|resolved| same_path(&resolved, expected)) =>
        {
            Ok(true)
        }
        Ok(_) => Err("整理位置已被其它类型的文件占用".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("无法核对整理文件位置：{error}")),
    }
}

fn current_locations(
    output: &Output,
    incoming_root: &str,
    library_root: &str,
    paths: &OrganizePaths,
) -> Result<(bool, bool), String> {
    for (declared, expected) in [
        (incoming_root, &paths.incoming),
        (library_root, &paths.library),
    ] {
        let canonical = std::fs::canonicalize(absolute_path(declared, "整理根目录")?)
            .map_err(|_| "整理根目录已不可用")?;
        if !canonical.is_dir() || !same_path(&canonical, expected) {
            return Err("整理根目录已改变，未自动处理".into());
        }
    }
    Ok((
        validate_location(&output.source_path, &paths.source, &paths.incoming)?,
        validate_location(&output.destination_path, &paths.destination, &paths.library)?,
    ))
}

impl Intent {
    fn locations(&self) -> Result<(bool, bool), String> {
        current_locations(
            &self.output,
            &self.incoming_root,
            &self.library_root,
            &self.paths,
        )
    }

    fn moved_fingerprint(&self) -> Result<Option<ReadingRenameFingerprint>, String> {
        if self.locations()? != (false, true) {
            return Err("源文件与目标文件的状态不符，未自动登记".into());
        }
        let target = read_file_identity(
            &self.paths.destination,
            matching_reading_format(&self.paths.source, &self.paths.destination),
        )?;
        if !self.original.same_content(&target) || self.locations()? != (false, true) {
            return Err("目标文件内容或位置已改变，未自动登记".into());
        }
        Ok(self.original.moved_reading_fingerprint(&target))
    }

    fn move_file(&self) -> Result<Option<ReadingRenameFingerprint>, String> {
        if self.locations()? != (true, false) {
            return Err("源或目标与整理记录不符，未移动或覆盖文件".into());
        }
        let current = read_file_identity(
            &self.paths.source,
            matching_reading_format(&self.paths.source, &self.paths.destination),
        )?;
        if current != self.original || self.locations()? != (true, false) {
            return Err("源文件内容或位置已改变，未移动文件".into());
        }
        move_file_no_replace(&self.paths.source, &self.paths.destination)?;
        self.moved_fingerprint()
    }
}

async fn pending_intent(
    connection: &mut SqliteConnection,
    task_id: &str,
) -> Result<Option<String>, String> {
    sqlx::query_scalar("SELECT intent_json FROM organized_move_intents WHERE task_id = ?")
        .bind(task_id)
        .fetch_optional(connection)
        .await
        .map_err(database_error)
}

fn decode_intent(raw: &str, task_id: &str) -> Result<Intent, String> {
    if raw.len() > INTENT_LIMIT {
        return Err("整理恢复记录过大，已保留".into());
    }
    let intent: Intent = serde_json::from_str(raw).map_err(|_| "整理恢复记录无效，已保留")?;
    let paths = &intent.paths;
    if intent.version != 1
        || intent.task_id != task_id
        || paths.already_present
        || same_path(&paths.source, &paths.destination)
        || [
            &paths.incoming,
            &paths.library,
            &paths.source,
            &paths.destination,
        ]
        .iter()
        .any(|path| !path.is_absolute() || crate::safe_fs::has_parent_component(path))
    {
        return Err("整理恢复记录身份不符，已保留".into());
    }
    require_child(&paths.incoming, &paths.source, "恢复源文件")?;
    require_child(&paths.library, &paths.destination, "恢复目标文件")?;
    Ok(intent)
}

async fn intent_ids(connection: &mut SqliteConnection) -> Result<Vec<String>, String> {
    let ids = sqlx::query_scalar(
        "SELECT task_id FROM organized_move_intents ORDER BY task_id LIMIT 1001",
    )
    .fetch_all(connection)
    .await
    .map_err(database_error)?;
    if ids.len() > 1000 {
        return Err("待恢复整理记录过多，请先核对文件位置".into());
    }
    Ok(ids)
}

async fn ensure_paths_unreserved(
    connection: &mut SqliteConnection,
    paths: &OrganizePaths,
) -> Result<(), String> {
    for id in intent_ids(connection).await? {
        let raw = pending_intent(connection, &id)
            .await?
            .ok_or("无法核对待恢复整理记录")?;
        let other = decode_intent(&raw, &id)?;
        if [&paths.source, &paths.destination].iter().any(|candidate| {
            same_path(candidate, &other.paths.source)
                || same_path(candidate, &other.paths.destination)
        }) {
            return Err("整理源或目标已有待恢复的任务，未移动文件".into());
        }
    }
    Ok(())
}

async fn register(
    connection: &mut SqliteConnection,
    task_id: &str,
    next: &str,
) -> Result<(), String> {
    let result = sqlx::query("UPDATE download_tasks SET organized_outputs_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND state = 'completed'")
        .bind(next).bind(task_id).execute(connection).await.map_err(database_error)?;
    if result.rows_affected() != 1 {
        return Err("整理任务已改变，未登记目标".into());
    }
    Ok(())
}

async fn save_reading_handoff(
    connection: &mut SqliteConnection,
    task_id: &str,
    output: &Output,
    fingerprint: Option<&ReadingRenameFingerprint>,
) -> Result<Option<String>, String> {
    let Some(fingerprint) = fingerprint else {
        return Ok(None);
    };
    let encoded = serde_json::to_string(fingerprint).map_err(|error| error.to_string())?;
    let id = sqlx::query_scalar("INSERT INTO organized_reading_handoffs (id, task_id, source_path, destination_path, fingerprint_json) VALUES (lower(hex(randomblob(16))), ?, ?, ?, ?) RETURNING id")
        .bind(task_id)
        .bind(&output.source_path)
        .bind(&output.destination_path)
        .bind(encoded)
        .fetch_one(connection)
        .await
        .map_err(database_error)?;
    Ok(Some(id))
}

#[tauri::command]
pub(crate) async fn list_organized_reading_handoffs(
    instances: tauri::State<'_, tauri_plugin_sql::DbInstances>,
) -> Result<Vec<OrganizedReadingHandoff>, String> {
    let pool = crate::completed_rename::pool(&instances).await?;
    reading_handoffs(&pool).await
}

async fn reading_handoffs(pool: &SqlitePool) -> Result<Vec<OrganizedReadingHandoff>, String> {
    initialize(pool).await?;
    let rows = sqlx::query_as::<_, (String, String, String, String, String)>(
        "SELECT handoff.id, handoff.task_id, handoff.source_path, handoff.destination_path, handoff.fingerprint_json
         FROM organized_reading_handoffs handoff
         JOIN download_tasks task ON task.id = handoff.task_id AND task.state = 'completed'
         WHERE EXISTS (
             SELECT 1 FROM json_each(CASE WHEN json_valid(task.organized_outputs_json) THEN task.organized_outputs_json ELSE '[]' END) output
             WHERE json_extract(CASE WHEN output.type = 'object' THEN output.value ELSE '{}' END, '$.sourcePath') = handoff.source_path
               AND json_extract(CASE WHEN output.type = 'object' THEN output.value ELSE '{}' END, '$.destinationPath') = handoff.destination_path
         ) ORDER BY handoff.rowid",
    )
    .fetch_all(pool)
    .await
    .map_err(database_error)?;
    // A damaged optional handoff does not block a different book's recovery.
    Ok(rows.into_iter().filter_map(|(id, task_id, source_path, destination_path, encoded)| {
        let reading_fingerprint = serde_json::from_str(&encoded).ok()?;
        Some(OrganizedReadingHandoff {
            id,
            task_id,
            output: Output { source_path, destination_path },
            reading_fingerprint,
        })
    }).collect())
}

#[tauri::command]
pub(crate) async fn ack_organized_reading_handoff(
    instances: tauri::State<'_, tauri_plugin_sql::DbInstances>,
    handoff_id: String,
) -> Result<(), String> {
    let pool = crate::completed_rename::pool(&instances).await?;
    ack_handoff(&pool, &handoff_id).await
}

async fn ack_handoff(pool: &SqlitePool, handoff_id: &str) -> Result<(), String> {
    if handoff_id.len() != 32 || !handoff_id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("整理续读记录编号无效".into());
    }
    initialize(pool).await?;
    sqlx::query("DELETE FROM organized_reading_handoffs WHERE id = ?")
        .bind(handoff_id)
        .execute(pool)
        .await
        .map_err(database_error)?;
    Ok(())
}

async fn clear_intent(connection: &mut SqliteConnection, task_id: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM organized_move_intents WHERE task_id = ?")
        .bind(task_id)
        .execute(connection)
        .await
        .map_err(database_error)?;
    Ok(())
}

fn result(
    status: &str,
    output: Output,
    reading_fingerprint: Option<ReadingRenameFingerprint>,
    reading_handoff_id: Option<String>,
) -> OrganizeFileResponse {
    OrganizeFileResponse {
        status: status.to_string(),
        source_path: output.source_path,
        destination_path: output.destination_path,
        registered: true,
        reading_fingerprint,
        reading_handoff_id,
    }
}

pub(crate) async fn organize(
    pool: &SqlitePool,
    task_id: String,
    source_path: String,
    destination_path: String,
    incoming_root: String,
    library_root: String,
) -> Result<OrganizeFileResponse, String> {
    if task_id.is_empty() || task_id.len() > 200 {
        return Err("整理任务编号无效".into());
    }
    let _operation = ORGANIZATIONS.get_or_init(Default::default).lock().await;
    initialize(pool).await?;
    let output = Output {
        source_path,
        destination_path,
    };
    let expected = {
        let mut connection = pool.acquire().await.map_err(database_error)?;
        let task = read_task(&mut connection, &task_id).await?;
        to_next_outputs(&task, &output)?;
        if pending_intent(&mut connection, &task_id).await?.is_some() {
            return Err("此任务还有待恢复的整理操作，请先检查整理记录".into());
        }
        task
    };
    let prepared = output.clone();
    let incoming = incoming_root.clone();
    let library = library_root.clone();
    let (paths, original) = run_blocking(move || {
        absolute_path(&prepared.source_path, "整理源文件")?;
        absolute_path(&prepared.destination_path, "整理目标文件")?;
        absolute_path(&incoming, "Incoming 根目录")?;
        let paths = prepare_organize_paths(
            &prepared.source_path,
            &prepared.destination_path,
            &incoming,
            &library,
        )?;
        let original = if paths.already_present {
            None
        } else {
            Some(read_file_identity(
                &paths.source,
                matching_reading_format(&paths.source, &paths.destination),
            )?)
        };
        Ok((paths, original))
    })
    .await?;
    let mut transaction = locked(pool).await?;
    if read_task(&mut transaction, &task_id).await? != expected
        || pending_intent(&mut transaction, &task_id).await?.is_some()
    {
        return Err("整理任务已改变，未移动文件".into());
    }
    let next = to_next_outputs(&expected, &output)?;
    ensure_paths_unreserved(&mut transaction, &paths).await?;
    let Some(original) = original else {
        let checked = output.clone();
        run_blocking(move || {
            if current_locations(&checked, &incoming_root, &library_root, &paths)? != (true, true) {
                return Err("原文件位置已改变，未登记目标".into());
            }
            Ok(())
        })
        .await?;
        register(&mut transaction, &task_id, &next).await?;
        transaction.commit().await.map_err(database_error)?;
        return Ok(result("already_present", output, None, None));
    };
    let intent = Intent {
        version: 1,
        task_id: task_id.clone(),
        expected,
        output: output.clone(),
        incoming_root,
        library_root,
        paths,
        original,
    };
    let checked = intent.clone();
    run_blocking(move || {
        if checked.locations()? != (true, false) {
            return Err("整理源或目标已经变化，未移动文件".into());
        }
        Ok(())
    })
    .await?;
    let encoded = serde_json::to_string(&intent).map_err(|error| error.to_string())?;
    if encoded.len() > INTENT_LIMIT {
        return Err("整理恢复记录过大，未移动文件".into());
    }
    sqlx::query("INSERT INTO organized_move_intents (task_id, intent_json) VALUES (?, ?)")
        .bind(&task_id)
        .bind(&encoded)
        .execute(&mut *transaction)
        .await
        .map_err(database_error)?;
    transaction.commit().await.map_err(database_error)?;

    let operation: Result<OrganizeFileResponse, String> = async {
        let mut transaction = locked(pool).await?;
        if pending_intent(&mut transaction, &task_id).await?.as_deref() != Some(encoded.as_str())
            || read_task(&mut transaction, &task_id).await? != intent.expected
        {
            return Err("整理任务或恢复记录已改变，未移动文件".into());
        }
        let fingerprint = run_blocking(move || intent.move_file()).await?;
        register(&mut transaction, &task_id, &next).await?;
        let handoff_id = save_reading_handoff(&mut transaction, &task_id, &output, fingerprint.as_ref()).await?;
        clear_intent(&mut transaction, &task_id).await?;
        transaction.commit().await.map_err(database_error)?;
        Ok(result("moved", output.clone(), fingerprint, handoff_id))
    }
    .await;
    operation.map_err(|error| {
        format!(
            "整理尚待恢复，请保留文件并核对 {} 与 {}：{error}",
            output.source_path, output.destination_path
        )
    })
}

#[tauri::command]
pub(crate) async fn recover_organized_downloads(
    instances: tauri::State<'_, tauri_plugin_sql::DbInstances>,
) -> Result<OrganizedRecoveryResponse, String> {
    let pool = crate::completed_rename::pool(&instances).await?;
    recover(&pool).await
}

async fn recover(pool: &SqlitePool) -> Result<OrganizedRecoveryResponse, String> {
    let _operation = ORGANIZATIONS.get_or_init(Default::default).lock().await;
    initialize(pool).await?;
    let ids = {
        let mut connection = pool.acquire().await.map_err(database_error)?;
        intent_ids(&mut connection).await?
    };
    let mut response = OrganizedRecoveryResponse::default();
    for task_id in ids {
        match recover_one(pool, &task_id).await {
            Ok(Some(result)) => response.recovered.push(result),
            Ok(None) => {}
            Err(error) => {
                response.pending += 1;
                response.messages.push(format!("任务 {task_id}：{error}"));
            }
        }
    }
    Ok(response)
}

async fn recover_one(
    pool: &SqlitePool,
    task_id: &str,
) -> Result<Option<RecoveredOrganization>, String> {
    let mut transaction = locked(pool).await?;
    let Some(raw) = pending_intent(&mut transaction, task_id).await? else {
        return Ok(None);
    };
    let intent = decode_intent(&raw, task_id)?;
    let task = read_task(&mut transaction, task_id).await?;
    if task != intent.expected {
        return Err("下载任务与整理前状态不符，保留恢复记录".into());
    }
    let next = to_next_outputs(&task, &intent.output)?;
    let output = intent.output.clone();
    let checked = run_blocking(move || match intent.locations()? {
        (true, false) => {
            let current = read_file_identity(&intent.paths.source, false)?;
            if !intent.original.same_content(&current) {
                return Err("源文件内容已改变".into());
            }
            Ok(None)
        }
        (false, true) => Ok(Some(intent.moved_fingerprint()?)),
        _ => Err("源文件与目标文件均存在或均缺失，保留恢复记录".into()),
    })
    .await
    .map_err(|error| {
        format!(
            "{error}；原路径 {}；目标路径 {}",
            output.source_path, output.destination_path
        )
    })?;
    let recovered = if let Some(fingerprint) = checked {
        register(&mut transaction, task_id, &next).await?;
        save_reading_handoff(&mut transaction, task_id, &output, fingerprint.as_ref()).await?;
        Some(RecoveredOrganization {
            task_id: task_id.into(),
            output,
            reading_fingerprint: fingerprint,
        })
    } else {
        None
    };
    clear_intent(&mut transaction, task_id).await?;
    transaction.commit().await.map_err(database_error)?;
    Ok(recovered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    struct Fixture {
        root: PathBuf,
        incoming: PathBuf,
        library: PathBuf,
        source: PathBuf,
        destination: PathBuf,
        pool: SqlitePool,
    }

    fn path_text(path: &Path) -> String {
        path.to_str().unwrap().to_owned()
    }

    impl Fixture {
        async fn new() -> Self {
            Self::with_disk_database(false).await
        }

        async fn with_disk_database(on_disk: bool) -> Self {
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!(
                "acgn-organized-recovery-{}-{nonce}",
                std::process::id()
            ));
            let incoming = root.join("Incoming");
            let library = root.join("Library");
            let task_folder = incoming.join("任务");
            std::fs::create_dir_all(&task_folder).unwrap();
            let source = task_folder.join("原稿.txt");
            let destination = library.join("Books").join("第一卷.txt");
            std::fs::write(&source, b"chapter body for recovery").unwrap();
            let pool = if on_disk {
                SqlitePoolOptions::new().max_connections(1)
                    .connect_with(SqliteConnectOptions::new().filename(root.join("profile.db")).create_if_missing(true))
                    .await.unwrap()
            } else {
                SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap()
            };
            sqlx::query("CREATE TABLE download_tasks (id TEXT PRIMARY KEY, state TEXT, directory TEXT, files_json TEXT, organized_outputs_json TEXT, final_path TEXT, updated_at TEXT)")
                .execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO download_tasks VALUES ('task','completed',?,?, '[]', NULL, '2026-12-01T00:00:00.000Z')")
                .bind(path_text(&incoming)).bind(serde_json::json!([path_text(&task_folder)]).to_string())
                .execute(&pool).await.unwrap();
            Self {
                root,
                incoming,
                library,
                source,
                destination,
                pool,
            }
        }

        async fn organize(&self) -> Result<OrganizeFileResponse, String> {
            organize(
                &self.pool,
                "task".into(),
                path_text(&self.source),
                path_text(&self.destination),
                path_text(&self.incoming),
                path_text(&self.library),
            )
            .await
        }

        async fn reopen_database(&self) -> SqlitePool {
            self.pool.close().await;
            SqlitePoolOptions::new().max_connections(1)
                .connect_with(SqliteConnectOptions::new().filename(self.root.join("profile.db")))
                .await.unwrap()
        }

        async fn saved_outputs(&self) -> serde_json::Value {
            let stored: String = sqlx::query_scalar(
                "SELECT organized_outputs_json FROM download_tasks WHERE id = 'task'",
            )
            .fetch_one(&self.pool)
            .await
            .unwrap();
            serde_json::from_str(&stored).unwrap()
        }

        async fn save_pre_move_intent(&self) {
            initialize(&self.pool).await.unwrap();
            let output = Output {
                source_path: path_text(&self.source),
                destination_path: path_text(&self.destination),
            };
            let incoming_root = path_text(&self.incoming);
            let library_root = path_text(&self.library);
            let paths = prepare_organize_paths(
                &output.source_path,
                &output.destination_path,
                &incoming_root,
                &library_root,
            )
            .unwrap();
            let original = read_file_identity(&paths.source, true).unwrap();
            let expected = read_task(&mut self.pool.acquire().await.unwrap(), "task")
                .await
                .unwrap();
            let intent = Intent {
                version: 1,
                task_id: "task".into(),
                expected,
                output,
                incoming_root,
                library_root,
                paths,
                original,
            };
            sqlx::query(
                "INSERT INTO organized_move_intents (task_id, intent_json) VALUES ('task', ?)",
            )
            .bind(serde_json::to_string(&intent).unwrap())
            .execute(&self.pool)
            .await
            .unwrap();
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[tokio::test]
    async fn organizes_registered_legacy_child_and_reports_committed_mapping() {
        let fixture = Fixture::new().await;
        let response = serde_json::to_value(fixture.organize().await.unwrap()).unwrap();
        assert_eq!(response["status"], "moved");
        assert_eq!(response["registered"], true);
        assert!(response["readingFingerprint"]["before"]["modifiedAt"].is_string());
        assert!(response["readingFingerprint"]["after"]["modifiedAt"].is_string());
        assert_eq!(
            fixture.saved_outputs().await,
            serde_json::json!([{
                "sourcePath": path_text(&fixture.source), "destinationPath": path_text(&fixture.destination),
            }])
        );
        assert!(!fixture.source.exists());
        assert_eq!(
            std::fs::read(&fixture.destination).unwrap(),
            b"chapter body for recovery"
        );
        let recovery = recover(&fixture.pool).await.unwrap();
        assert_eq!(recovery.pending, 0);
        assert!(recovery.recovered.is_empty());
        let intent_count: i64 = sqlx::query_scalar("SELECT count(*) FROM organized_move_intents")
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
        assert_eq!(intent_count, 0);
        let handoffs = serde_json::to_value(reading_handoffs(&fixture.pool).await.unwrap()).unwrap();
        assert_eq!(
            handoffs,
            serde_json::json!([{
                "id": response["readingHandoffId"], "taskId": "task",
                "sourcePath": path_text(&fixture.source), "destinationPath": path_text(&fixture.destination),
                "readingFingerprint": response["readingFingerprint"],
            }])
        );
        assert_eq!(response["readingHandoffId"].as_str().unwrap().len(), 32);
    }

    #[tokio::test]
    async fn registration_failure_recovers_only_a_verified_target_without_replacing_files() {
        let fixture = Fixture::with_disk_database(true).await;
        sqlx::query("CREATE TRIGGER fail_organize_write BEFORE UPDATE OF organized_outputs_json ON download_tasks BEGIN SELECT RAISE(ABORT, 'injected write failure'); END")
            .execute(&fixture.pool).await.unwrap();
        match fixture.organize().await {
            Err(error) => assert!(error.contains("尚待恢复"), "{error}"),
            Ok(_) => panic!("injected registration failure was ignored"),
        }
        assert!(!fixture.source.exists());
        assert_eq!(fixture.saved_outputs().await, serde_json::json!([]));
        assert!(reading_handoffs(&fixture.pool).await.unwrap().is_empty());
        assert!(sqlx::query("DELETE FROM download_tasks WHERE id = 'task'")
            .execute(&fixture.pool)
            .await
            .is_err());
        assert_eq!(recover(&fixture.pool).await.unwrap().pending, 1);
        sqlx::query("DROP TRIGGER fail_organize_write")
            .execute(&fixture.pool)
            .await
            .unwrap();

        // Restore-like or replacement files are not removed, including a new file at the old path.
        std::fs::write(&fixture.source, b"unrelated source").unwrap();
        assert_eq!(recover(&fixture.pool).await.unwrap().pending, 1);
        assert_eq!(std::fs::read(&fixture.source).unwrap(), b"unrelated source");
        assert_eq!(
            std::fs::read(&fixture.destination).unwrap(),
            b"chapter body for recovery"
        );
        std::fs::remove_file(&fixture.source).unwrap();

        let verified = std::fs::read(&fixture.destination).unwrap();
        std::fs::write(&fixture.destination, vec![b'x'; verified.len()]).unwrap();
        assert_eq!(recover(&fixture.pool).await.unwrap().pending, 1);
        assert_eq!(fixture.saved_outputs().await, serde_json::json!([]));
        std::fs::write(&fixture.destination, verified).unwrap();
        let repaired = recover(&fixture.pool).await.unwrap();
        assert_eq!(repaired.pending, 0);
        let repaired = serde_json::to_value(&repaired.recovered).unwrap();
        assert_eq!(repaired[0]["taskId"], "task");
        assert_eq!(
            repaired[0]["destinationPath"],
            path_text(&fixture.destination)
        );
        assert!(repaired[0]["readingFingerprint"]["before"]["modifiedAt"].is_string());
        assert!(repaired[0]["readingFingerprint"]["after"]["modifiedAt"].is_string());
        assert_eq!(
            fixture.saved_outputs().await[0]["destinationPath"],
            path_text(&fixture.destination)
        );
        assert!(recover(&fixture.pool).await.unwrap().recovered.is_empty());
        // A second interruption after native recovery committed must leave enough
        // evidence for the next process even though the move intent is gone.
        let reopened = fixture.reopen_database().await;
        assert!(recover(&reopened).await.unwrap().recovered.is_empty());
        let handoffs = reading_handoffs(&reopened).await.unwrap();
        let [handoff] = handoffs.as_slice() else { panic!("expected one unacknowledged handoff"); };
        assert_eq!(handoff.task_id, "task");
        assert_eq!(handoff.output.source_path, path_text(&fixture.source));
        assert_eq!(handoff.output.destination_path, path_text(&fixture.destination));
        assert_eq!(serde_json::to_value(&handoff.reading_fingerprint).unwrap(), repaired[0]["readingFingerprint"]);
        assert_eq!(reading_handoffs(&reopened).await.unwrap()[0].id, handoff.id);
        ack_handoff(&reopened, &handoff.id).await.unwrap();
        ack_handoff(&reopened, &handoff.id).await.unwrap();
        assert!(reading_handoffs(&reopened).await.unwrap().is_empty());
        reopened.close().await;
        assert!(!fixture.source.exists());
    }

    #[tokio::test]
    async fn a_changed_mapping_cannot_replay_an_old_reading_handoff() {
        let fixture = Fixture::new().await;
        fixture.organize().await.unwrap();
        let handoffs = reading_handoffs(&fixture.pool).await.unwrap();
        let [handoff] = handoffs.as_slice() else { panic!("expected one unacknowledged handoff"); };
        sqlx::query("UPDATE download_tasks SET organized_outputs_json = ? WHERE id = 'task'")
            .bind(serde_json::json!(["invalid row", {
                "sourcePath": path_text(&fixture.source),
                "destinationPath": path_text(&fixture.destination.with_file_name("replacement.txt")),
            }]).to_string())
            .execute(&fixture.pool)
            .await
            .unwrap();
        assert!(reading_handoffs(&fixture.pool).await.unwrap().is_empty());
        assert!(ack_handoff(&fixture.pool, "not an id").await.is_err());
        ack_handoff(&fixture.pool, &handoff.id).await.unwrap();
    }

    #[tokio::test]
    async fn pre_move_intent_clears_only_if_the_original_file_is_unchanged() {
        let fixture = Fixture::new().await;
        fixture.save_pre_move_intent().await;
        std::fs::write(&fixture.destination, b"destination appeared concurrently").unwrap();
        assert_eq!(recover(&fixture.pool).await.unwrap().pending, 1);
        assert_eq!(
            std::fs::read(&fixture.destination).unwrap(),
            b"destination appeared concurrently"
        );
        std::fs::remove_file(&fixture.destination).unwrap();
        let response = recover(&fixture.pool).await.unwrap();
        assert_eq!(response.pending, 0);
        assert!(response.recovered.is_empty());
        assert_eq!(fixture.saved_outputs().await, serde_json::json!([]));
        assert_eq!(
            std::fs::read(&fixture.source).unwrap(),
            b"chapter body for recovery"
        );
    }

    #[tokio::test]
    async fn a_second_task_cannot_reserve_either_path_of_a_pending_move() {
        let fixture = Fixture::new().await;
        fixture.save_pre_move_intent().await;
        sqlx::query("INSERT INTO download_tasks SELECT 'other', state, directory, files_json, organized_outputs_json, final_path, updated_at FROM download_tasks WHERE id = 'task'")
            .execute(&fixture.pool).await.unwrap();
        let second_source = fixture.source.with_file_name("另一原稿.txt");
        let second_destination = fixture.destination.with_file_name("另一目标.txt");
        std::fs::write(&second_source, b"unrelated file").unwrap();

        for (source, destination) in [
            (&fixture.source, &second_destination),
            (&second_source, &fixture.destination),
        ] {
            match organize(
                &fixture.pool,
                "other".into(),
                path_text(source),
                path_text(destination),
                path_text(&fixture.incoming),
                path_text(&fixture.library),
            )
            .await
            {
                Err(error) => assert!(error.contains("已有待恢复的任务"), "{error}"),
                Ok(_) => panic!("another task reserved a conflicting path"),
            }
        }
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM organized_move_intents")
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
        assert_eq!(count, 1);
        assert!(!fixture.destination.exists() && !second_destination.exists());
        assert_eq!(
            std::fs::read(&fixture.source).unwrap(),
            b"chapter body for recovery"
        );
        assert_eq!(std::fs::read(&second_source).unwrap(), b"unrelated file");
    }
}
