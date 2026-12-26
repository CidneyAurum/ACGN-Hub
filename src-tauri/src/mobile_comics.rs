//! Android document picker for comics and their user-owned reading data.
use serde_json::Value;
#[cfg(any(target_os = "android", test))]
use std::{fs, io::Seek, path::Path};

#[tauri::command]
pub async fn comic_document(
    app: tauri::AppHandle,
    action: String,
    content: Option<String>,
    known: Option<Vec<String>>,
) -> Result<Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, action, content, known);
        Err("此文件选择器仅用于 Android".into())
    }
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        match action.as_str() {
            "importComic" | "readBackup" if content.is_none() => {}
            "writeNotes" | "writeBackup"
                if content
                    .as_ref()
                    .is_some_and(|s| !s.trim().is_empty() && s.len() <= 16 * 1024 * 1024) => {}
            _ => return Err("漫画文件操作无效，或导出内容超过 16 MiB".into()),
        }
        let result: Value = app
            .state::<crate::mobile_files::AndroidFiles>()
            .0
            .run_mobile_plugin_async(
                "comicDocument",
                serde_json::json!({
                    "action": action, "content": content,
                }),
            )
            .await
            .map_err(|error| format!("系统文件选择器：{error}"))?;
        if action != "importComic" || result["cancelled"] == true {
            return Ok(result);
        }
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| "无法定位私有文件夹")?
            .join("files/Files");
        crate::run_blocking(move || {
            let temporary = result["temporary"].as_str().ok_or("未取得漫画副本")?;
            let name = result["name"].as_str().unwrap_or("漫画.cbz");
            import_comic(&root, temporary, name, &known.unwrap_or_default())
        })
        .await
    }
}

#[cfg(any(target_os = "android", test))]
fn import_comic(
    root: &Path,
    temporary: &str,
    name: &str,
    known: &[String],
) -> Result<Value, String> {
    use crate::{mobile_files::checked_private_path, safe_fs};
    if !temporary.starts_with("comic-import-")
        || !temporary.ends_with(".part")
        || !temporary
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err("临时文件名无效".into());
    }
    let input = root.join("Incoming").join(temporary);
    let input = checked_private_path(root, &input.to_string_lossy(), "漫画临时文件", false)?;
    let publish = || -> Result<Value, String> {
        let mut file = fs::File::open(&input).map_err(|_| "无法打开漫画副本")?;
        let pages = crate::local_viewer::import_comic_page_count(&mut file)?;
        file.rewind().map_err(|_| "无法读取漫画副本")?;
        let (_, digest) = safe_fs::sha256_reader(file).map_err(|_| "校验漫画副本失败")?;
        if known.contains(&digest) {
            return Ok(serde_json::json!({ "duplicate": true }));
        }
        let directory = crate::mobile_files::ensure_private_directory(
            root,
            &root.join("Library/Books/Imported").to_string_lossy(),
            "导入目录",
        )?;
        let dest = directory.join(format!("{digest}.cbz"));
        let dest = checked_private_path(root, &dest.to_string_lossy(), "漫画副本", true)?;
        if dest.try_exists().map_err(|_| "无法核对已有漫画")? {
            // A prior process may have exited between publication and registration.
            let existing = fs::File::open(&dest).map_err(|_| "无法核对已有漫画")?;
            if safe_fs::sha256_reader(existing)
                .map_err(|_| "无法核对已有漫画")?
                .1
                != digest
            {
                return Err("已有同名文件内容不同，已停止导入".into());
            }
        } else {
            safe_fs::move_file_no_replace(&input, &dest)?;
        }
        // A document provider's display name is a label only, never a path.
        let title: String = name
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .chars()
            .filter(|c| !c.is_control())
            .take(180)
            .collect();
        Ok(serde_json::json!({
            "path": dest, "directory": directory, "name": title, "pages": pages,
            "sha256": digest,
        }))
    };
    let result = publish();
    if input.exists() {
        let _ = fs::remove_file(input);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    #[test]
    fn selected_comic_is_validated_deduplicated_and_kept_inside_the_private_library() {
        let root = std::env::temp_dir().join(format!(
            "acgn-comic-import-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let incoming = root.join("Incoming");
        fs::create_dir_all(&incoming).unwrap();
        let name = "comic-import-123.part";
        let file = incoming.join(name);
        let mut zip = zip::ZipWriter::new(fs::File::create(&file).unwrap());
        zip.start_file("chapter/01.png", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"\x89PNG\r\n\x1a\nsynthetic").unwrap();
        drop(zip.finish().unwrap());
        let result = import_comic(&root, name, "../Example.zip", &[]).unwrap();
        assert_eq!(result["name"], "Example.zip");
        assert_eq!(result["pages"], 1);
        assert!(!file.exists());
        let destination = Path::new(result["path"].as_str().unwrap());
        let expected = fs::canonicalize(root.join("Library/Books/Imported")).unwrap();
        assert_eq!(destination.parent().unwrap(), expected);
        fs::copy(destination, &file).unwrap();
        let digest = result["sha256"].as_str().unwrap().to_owned();
        let duplicate = import_comic(&root, name, "Renamed.cbz", &[digest]).unwrap();
        assert_eq!(duplicate["duplicate"], true);
        assert!(!file.exists());
        assert!(destination.exists());
        let mut invalid = zip::ZipWriter::new(fs::File::create(&file).unwrap());
        invalid.start_file("page.png", SimpleFileOptions::default()).unwrap();
        invalid.write_all(b"<html>Not an image</html>").unwrap();
        drop(invalid.finish().unwrap());
        let error = import_comic(&root, name, "fake.cbz", &[]).unwrap_err();
        assert!(error.contains("第 1 页"));
        assert!(!file.exists());
        fs::write(&file, b"invalid").unwrap();
        assert!(import_comic(&root, name, "broken.cbz", &[]).is_err());
        assert!(!file.exists());
        assert!(import_comic(&root, "comic-import-../x.part", "bad.cbz", &[]).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
