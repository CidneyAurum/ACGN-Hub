#[cfg(any(desktop, test))]
use crate::safe_fs::{has_parent_component, AtomicOutput};
#[cfg(any(desktop, test))]
use serde_json::Value;
#[cfg(any(desktop, test))]
use std::io::Write;
#[cfg(any(desktop, test))]
use std::path::PathBuf;

#[cfg(any(desktop, test))]
const MAX_BYTES: usize = 2 * 1024 * 1024;
#[cfg(any(desktop, test))]
const MAX_PROFILE_BYTES: usize = 16 * 1024 * 1024;
#[cfg(any(desktop, test))]
const MAX_RECORDS: usize = 4_000;

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DisplayNamesBackupV2 {
    format: String,
    version: u64,
    preferences: Vec<DisplayNamePreferenceV2>,
}

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum DisplayNamePreferenceV2 {
    Catalogue {
        id: String,
        title: String,
    },
    Source {
        source: DisplayNameSourceV2,
        title: String,
    },
}

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct DisplayNameSourceV2 {
    #[serde(rename = "type")]
    source_type: String,
    catalogue: String,
    item_id: String,
}

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkUpdatesBackup {
    format: String,
    version: u64,
    records: Vec<WorkUpdateRecord>,
}

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkUpdateRecord {
    binding: WorkUpdateBinding,
    snapshot: WorkUpdateSnapshot,
}

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WorkUpdateBinding {
    media_id: String,
    config_id: String,
    config_type: String,
    endpoint: String,
    source_item_id: String,
    title: String,
}

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WorkUpdateSnapshot {
    checked_at: String,
    seen: Vec<String>,
    unread: Vec<UnreadWorkUpdate>,
}

#[cfg(any(desktop, test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct UnreadWorkUpdate {
    id: String,
    title: String,
}

#[tauri::command]
pub(crate) async fn save_comic_backup(
    window: tauri::WebviewWindow,
    content: String,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        if content.len() > MAX_PROFILE_BYTES || !serde_json::from_str::<Value>(&content)
            .is_ok_and(|value| value["version"] == 1 && value["notes"].is_array() && value["history"].is_array())
        {
            return Err("漫画记录无效或超过 16 MiB".into());
        }
        save_export(window, content, "保存漫画记录", "ACGN-漫画记录.json", "JSON 备份", "json").await
    }
    #[cfg(not(desktop))]
    {
        let _ = (window, content);
        Err("移动端请复制备份文本".into())
    }
}

#[tauri::command]
pub(crate) async fn save_local_backup(
    window: tauri::WebviewWindow,
    content: String,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let file_name = backup_file_name(&content)?;
        save_export(window, content, "保存备份", file_name, "JSON 备份", "json").await
    }
    #[cfg(not(desktop))]
    {
        let _ = (window, content);
        Err("移动端请复制备份文本".to_string())
    }
}

#[tauri::command]
pub(crate) async fn save_reading_notes_markdown(
    window: tauri::WebviewWindow,
    content: String,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        if content.trim().is_empty() || content.len() > 4 * 1024 * 1024 || content.contains('\0') {
            return Err("要保存的 Markdown 文本为空、过大或包含无效字符".into());
        }
        save_export(
            window, content, "保存阅读书签", "acgn-hub-reading-notes.md", "Markdown", "md",
        ).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (window, content);
        Err("移动端请复制 Markdown 文本".into())
    }
}

#[cfg(desktop)]
async fn save_export(
    window: tauri::WebviewWindow,
    content: String,
    title: &str,
    file_name: &str,
    filter: &str,
    extension: &'static str,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .set_file_name(file_name)
        .add_filter(filter, &[extension])
        .save_file(move |choice| { let _ = send.send(choice); });
    let Some(choice) = receive.await.map_err(|_| "无法打开另存为对话框")? else {
        return Ok(false);
    };
    let path = choice.into_path().map_err(|_| "请选择本地文件路径")?;
    crate::run_blocking(move || {
        write_export(path, &content, extension)?;
        Ok(true)
    }).await
}

#[cfg(any(desktop, test))]
fn backup_file_name(content: &str) -> Result<&'static str, String> {
    if content.len() > MAX_PROFILE_BYTES { return Err("完整备份超过 16 MiB".into()); }
    let oversized = content.len() > MAX_BYTES;
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let value: Value = serde_json::from_str(content).map_err(|_| if oversized { "备份超过 2 MB" } else { "备份不是有效的 JSON" })?;
    let object = value.as_object().ok_or("不支持的备份格式")?;
    let format = object.get("format").and_then(Value::as_str);
    let version = object.get("version").and_then(Value::as_u64);
    if object.len() != 3 {
        return Err("不支持的备份格式或版本".to_string());
    }
    if format == Some("acgn-hub.profile-backup") && version == Some(1) {
        let sections = object.get("sections").and_then(Value::as_object).ok_or("完整备份记录格式无效")?;
        let mut total = 0;
        if sections.len() != 6 { return Err("完整备份记录格式无效".into()); }
        for key in ["library", "positions", "notes"] {
            total += sections.get(key).and_then(Value::as_array).ok_or("完整备份记录格式无效")?.len();
        }
        if total > MAX_RECORDS * 2 || !["displayNames", "bindings", "updates"].into_iter().all(|key| {
            sections.get(key).and_then(Value::as_str).is_some_and(|section| section.len() <= MAX_BYTES)
        }) { return Err("完整备份记录格式无效或过多".into()); }
        return Ok("acgn-hub-profile-backup.json");
    }
    if oversized { return Err("备份超过 2 MB".into()); }
    if format == Some("acgn-hub.display-names") && version == Some(2) {
        validate_display_names_v2(content)?;
        return Ok("acgn-hub-display-names.json");
    }
    if version != Some(1) {
        return Err("不支持的备份格式或版本".to_string());
    }
    let (file_name, records, fields): (&str, &str, &[&str]) = match format {
        Some("acgn-hub.display-names") => (
            "acgn-hub-display-names.json",
            "preferences",
            &["id", "title"],
        ),
        Some("acgn-hub.confirmed-source-works") => (
            "acgn-hub-confirmed-source-works.json",
            "bindings",
            &[
                "mediaId",
                "configId",
                "configType",
                "endpoint",
                "sourceItemId",
                "title",
            ],
        ),
        Some("acgn-hub.work-updates") => {
            validate_work_updates_backup(content)?;
            return Ok("acgn-hub-work-updates.json");
        }
        _ => return Err("不支持的备份格式".to_string()),
    };
    let entries = object
        .get(records)
        .and_then(Value::as_array)
        .ok_or("备份记录格式无效")?;
    if entries.len() > MAX_RECORDS {
        return Err("备份最多支持 4000 条记录".to_string());
    }
    if !entries.iter().all(|entry| {
        entry.as_object().is_some_and(|item| {
            item.len() == fields.len()
                && fields.iter().all(|field| {
                    item.get(*field)
                        .and_then(Value::as_str)
                        .is_some_and(backup_text)
                })
        })
    }) {
        return Err("备份记录格式无效".to_string());
    }
    Ok(file_name)
}

#[cfg(any(desktop, test))]
fn backup_text(text: &str) -> bool {
    !text.trim().is_empty() && !text.chars().any(|value| value.is_ascii_control())
}

#[cfg(any(desktop, test))]
fn validate_display_names_v2(content: &str) -> Result<(), String> {
    let backup: DisplayNamesBackupV2 =
        serde_json::from_str(content).map_err(|_| "备份记录格式无效")?;
    if backup.format != "acgn-hub.display-names" || backup.version != 2 {
        return Err("不支持的备份格式或版本".to_string());
    }
    if backup.preferences.len() > MAX_RECORDS {
        return Err("备份最多支持 4000 条记录".to_string());
    }
    let mut media_ids = std::collections::HashSet::new();
    let mut source_ids = std::collections::HashSet::new();
    for preference in &backup.preferences {
        let (title, identity_valid, unique) = match preference {
            DisplayNamePreferenceV2::Catalogue { id, title } => (
                title,
                id.strip_prefix("bangumi:")
                    .or_else(|| id.strip_prefix("vndb:v"))
                    .is_some_and(|number| positive_ascii_number(number, 16)),
                media_ids.insert(id),
            ),
            DisplayNamePreferenceV2::Source { source, title } => {
                let source_type = source.source_type.as_str();
                let item_id = if source_type == "mangadex" {
                    source.item_id.to_ascii_lowercase()
                } else {
                    source.item_id.clone()
                };
                (
                    title,
                    source.catalogue.len() == 64
                        && source
                            .catalogue
                            .bytes()
                            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                        && display_name_source_item_id(source_type, &item_id),
                    source_ids.insert((source_type, source.catalogue.as_str(), item_id)),
                )
            }
        };
        if !identity_valid || !backup_text(title) || title.encode_utf16().count() > 160 {
            return Err("备份记录格式无效".to_string());
        }
        if !unique {
            return Err("备份中有重复的作品 ID".to_string());
        }
    }
    Ok(())
}

#[cfg(any(desktop, test))]
fn positive_ascii_number(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && !value.starts_with('0')
        && value.bytes().all(|byte| byte.is_ascii_digit())
}

#[cfg(any(desktop, test))]
fn display_name_source_item_id(source_type: &str, value: &str) -> bool {
    match source_type {
        "lnovel" | "wenku8_epub" => positive_ascii_number(value, 9),
        "mangabz" => positive_ascii_number(value, 12),
        "mangadex" => {
            value.len() == 36
                && value.bytes().enumerate().all(|(index, byte)| match index {
                    8 | 13 | 18 | 23 => byte == b'-',
                    _ => byte.is_ascii_hexdigit(),
                })
        }
        "copymanga" => {
            !value.is_empty()
                && value.chars().count() <= 160
                && value
                    .chars()
                    .all(|character| character.is_alphanumeric() || matches!(character, '_' | '-'))
        }
        _ => false,
    }
}

#[cfg(any(desktop, test))]
fn validate_work_updates_backup(content: &str) -> Result<(), String> {
    let backup: WorkUpdatesBackup =
        serde_json::from_str(content).map_err(|_| "备份记录格式无效")?;
    if backup.format != "acgn-hub.work-updates" || backup.version != 1 {
        return Err("不支持的备份格式或版本".to_string());
    }
    if backup.records.len() > MAX_RECORDS {
        return Err("备份最多支持 4000 条记录".to_string());
    }
    if !backup.records.iter().all(|record| {
        let binding = &record.binding;
        let snapshot = &record.snapshot;
        [
            binding.media_id.as_str(),
            &binding.config_id,
            &binding.config_type,
            &binding.endpoint,
            &binding.source_item_id,
            &binding.title,
            &snapshot.checked_at,
        ]
        .into_iter()
        .all(backup_text)
            && snapshot.seen.iter().all(|id| backup_text(id))
            && snapshot
                .unread
                .iter()
                .all(|item| backup_text(&item.id) && backup_text(&item.title))
    }) {
        return Err("备份记录格式无效".to_string());
    }
    Ok(())
}

#[cfg(test)]
fn write_backup(path: PathBuf, content: &str) -> Result<(), String> {
    write_export(path, content, "json")
}

#[cfg(any(desktop, test))]
fn write_export(path: PathBuf, content: &str, suffix: &str) -> Result<(), String> {
    if !path.is_absolute() || has_parent_component(&path) {
        return Err("备份文件必须使用有效的绝对路径".to_string());
    }
    if !path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case(suffix))
    {
        return Err(format!("保存文件必须使用 .{suffix} 扩展名"));
    }
    let name = path.file_name().ok_or("备份文件名无效")?;
    #[cfg(windows)]
    if name.to_string_lossy().contains(':') {
        return Err("备份文件名无效".to_string());
    }
    let parent = std::fs::canonicalize(path.parent().ok_or("找不到备份文件夹")?)
        .map_err(|error| format!("备份文件夹不可用：{error}"))?;
    let mut output = AtomicOutput::new(parent.join(name))?;
    let mut file = output.take_file();
    file.write_all(content.as_bytes())
        .map_err(|error| format!("写入备份失败：{error}"))?;
    output.publish(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn complete_backup_has_an_explicit_safe_filename_and_section_shape() {
        let backup = r#"{"format":"acgn-hub.profile-backup","version":1,"sections":{"library":[],"displayNames":"{}","bindings":"{}","updates":"{}","positions":[],"notes":[]}}"#;
        assert_eq!(backup_file_name(backup).unwrap(), "acgn-hub-profile-backup.json");
        assert!(backup_file_name(&backup.replace("\"notes\":[]", "\"notes\":{}" )).is_err());
        assert!(backup_file_name(&backup.replace("\"notes\":[]", "\"notes\":[],\"secrets\":[]" )).is_err());
    }

    const TITLES: &str = r#"{"format":"acgn-hub.display-names","version":1,"preferences":[{"id":"bangumi:1","title":"我的书名"}]}"#;
    const TITLES_V2: &str = r#"{
      "format":"acgn-hub.display-names",
      "version":2,
      "preferences":[
        {"id":"bangumi:1","title":"我的书名"},
        {"id":"vndb:v123","title":"我的游戏名"},
        {"source":{"type":"wenku8_epub","catalogue":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","itemId":"73"},"title":"我的来源书名"},
        {"source":{"type":"copymanga","catalogue":"1123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","itemId":"伊藤-短篇2"},"title":"我的漫画名"}
      ]
    }"#;
    const BINDINGS: &str = r#"{"format":"acgn-hub.confirmed-source-works","version":1,"bindings":[{"mediaId":"bangumi:1","configId":"source","configType":"lnovel","endpoint":"https://example.test","sourceItemId":"4","title":"我的书名"}]}"#;
    const UPDATES: &str = r#"{
      "format":"acgn-hub.work-updates",
      "version":1,
      "records":[{
        "binding":{"mediaId":"bangumi:1","configId":"source","configType":"wenku8_epub","endpoint":"https://example.test","sourceItemId":"4","title":"我的书名"},
        "snapshot":{"checkedAt":"2026-11-30T00:00:00.000Z","seen":["volume:1","volume:2"],"unread":[{"id":"volume:2","title":"第二卷"}]}
      }]
    }"#;

    #[test]
    fn accepts_only_the_supported_versioned_backup_formats() {
        assert_eq!(
            backup_file_name(TITLES).unwrap(),
            "acgn-hub-display-names.json"
        );
        assert_eq!(
            backup_file_name(&format!("\u{feff}{TITLES_V2}")).unwrap(),
            "acgn-hub-display-names.json"
        );
        assert_eq!(
            backup_file_name(&TITLES.replace("bangumi:1", "source:builtin:lnovel:73")).unwrap(),
            "acgn-hub-display-names.json"
        );
        assert_eq!(
            backup_file_name(BINDINGS).unwrap(),
            "acgn-hub-confirmed-source-works.json",
        );
        assert_eq!(
            backup_file_name(&format!("\u{feff}{UPDATES}")).unwrap(),
            "acgn-hub-work-updates.json",
        );
        for invalid in [
            TITLES.replace("display-names", "other"),
            TITLES.replace("\"version\":1", "\"version\":3"),
            BINDINGS.replace("\"version\":1", "\"version\":2"),
            UPDATES.replace("\"version\":1", "\"version\":2"),
            TITLES.replace("preferences", "bindings"),
            TITLES.replace("\"我的书名\"", "13"),
            TITLES.replace("\"我的书名\"", "\"我的书名\",\"extra\":\"data\""),
            "not json".to_string(),
        ] {
            assert!(backup_file_name(&invalid).is_err());
        }
    }

    #[test]
    fn validates_display_name_v2_identity_and_rejects_extra_fields() {
        for (from, to) in [
            (r#""version":2"#, r#""version":1,"version":2"#),
            ("bangumi:1", "source:builtin:lnovel:73"),
            ("vndb:v123", "vndb:v0123"),
            ("bangumi:1", "Bangumi:1"),
            ("bangumi:1", "bangumi:11111111111111111"),
            ("wenku8_epub", "custom"),
            ("wenku8_epub", "mangadex"),
            ("伊藤-短篇2", "a/work"),
            ("0123456789abcdef", "0123456789abcdeF"),
            ("0123456789abcdef", "0123456789abcde"),
            (r#""itemId":"73""#, r#""itemId":"00""#),
            (r#""itemId":"73""#, r#""itemId":73"#),
            (
                r#""itemId":"73""#,
                r#""itemId":"73","endpoint":"https://example.test""#,
            ),
            (r#""itemId":"73""#, r#""itemId":"7","itemId":"73""#),
            (r#""source":{"#, r#""id":"bangumi:2","source":{"#),
            (r#""title":"我的书名""#, r#""title":"我的书名\u007f""#),
        ] {
            let invalid = TITLES_V2.replace(from, to);
            assert_ne!(invalid, TITLES_V2);
            assert!(backup_file_name(&invalid).is_err(), "accepted {invalid}");
        }
        assert!(backup_file_name(&TITLES_V2.replace("我的书名", &"😀".repeat(80))).is_ok());
        assert!(backup_file_name(&TITLES_V2.replace("我的书名", &"😀".repeat(81))).is_err());
    }

    #[test]
    fn distinguishes_source_identities_by_catalogue_and_rejects_duplicates() {
        let mut value: Value = serde_json::from_str(TITLES_V2).unwrap();
        let entries = value["preferences"].as_array_mut().unwrap();
        let mut another_catalogue = entries[2].clone();
        another_catalogue["source"]["catalogue"] = Value::String("e".repeat(64));
        entries.push(another_catalogue);
        assert!(backup_file_name(&value.to_string()).is_ok());

        for index in [0, 2] {
            let mut duplicate = value.clone();
            let entries = duplicate["preferences"].as_array_mut().unwrap();
            entries.push(entries[index].clone());
            assert!(backup_file_name(&duplicate.to_string())
                .unwrap_err()
                .contains("重复"));
        }
    }

    #[test]
    fn rejects_unapproved_fields_types_and_control_characters_in_work_update_backups() {
        for (from, to) in [
            (r#""version":1"#, r#""version":1,"extra":true"#),
            (r#""version":1"#, r#""version":2,"version":1"#),
            (r#""binding":{"#, r#""extra":"payload","binding":{"#),
            (
                r#""configId":"source"#,
                r#""configId":"source","token":"secret""#,
            ),
            (r#""sourceItemId":"4"#, r#""sourceItemId":4"#),
            (r#""snapshot":{"#, r#""snapshot":{"extra":true,"#),
            (
                r#""checkedAt":"2026-11-30T00:00:00.000Z"#,
                r#""checkedAt":null"#,
            ),
            (r#""seen":["volume:1","volume:2"]"#, r#""seen":[1]"#),
            (r#""seen":["volume:1","volume:2"]"#, r#""seen":["\u007f"]"#),
            (r#""unread":[{"#, r#""unread":[{"extra":true,"#),
            (r#""title":"第二卷"#, r#""title":"第二卷\u0000"#),
            (r#""id":"volume:2"#, r#""id":" ""#),
        ] {
            let invalid = UPDATES.replace(from, to);
            assert_ne!(invalid, UPDATES);
            assert!(backup_file_name(&invalid).is_err(), "accepted {invalid}");
        }
    }

    #[test]
    fn enforces_byte_and_record_limits() {
        assert!(backup_file_name(&"字".repeat(MAX_BYTES / 3 + 1))
            .unwrap_err()
            .contains("2 MB"));
        let entries = vec![serde_json::json!({"id":"bangumi:1","title":"测试"}); MAX_RECORDS + 1];
        let document = serde_json::json!({
            "format": "acgn-hub.display-names", "version": 1, "preferences": entries,
        });
        assert!(backup_file_name(&document.to_string())
            .unwrap_err()
            .contains("4000"));
        let mut document_v2 = document;
        document_v2["version"] = Value::from(2);
        assert!(backup_file_name(&document_v2.to_string())
            .unwrap_err()
            .contains("4000"));
        let mut updates: Value = serde_json::from_str(UPDATES).unwrap();
        let entry = updates["records"][0].clone();
        updates["records"] = Value::Array(vec![entry; MAX_RECORDS + 1]);
        assert!(backup_file_name(&updates.to_string())
            .unwrap_err()
            .contains("4000"));
    }

    #[test]
    fn publishes_complete_exports_without_clobbering_existing_files() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("acgn-backup-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let file = root.join("作品备份.JSON");
        write_backup(file.clone(), TITLES).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), TITLES);
        assert!(write_backup(file.clone(), BINDINGS).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), TITLES);
        assert!(write_backup(root.join("work.txt"), TITLES).is_err());
        let markdown = root.join("阅读书签.MD");
        let note = "# 第三卷\n\n> 回看第二章\n";
        write_export(markdown.clone(), note, "md").unwrap();
        assert!(write_export(markdown.clone(), "replacement", "md").is_err());
        assert_eq!(fs::read_to_string(&markdown).unwrap(), note);
        assert!(write_export(root.join("notes.json"), note, "md").is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_file(markdown).unwrap();
        fs::remove_file(file).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
