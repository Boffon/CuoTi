use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

/// 旧版（ZhiTi 2.x）以「一表一目录」的 JSON 文件存储；首次启动时导入 SQLite。
const LEGACY_STORES: [&str; 5] = ["papers", "questions", "knowledge", "settings", "files"];
const DATA_DIR_NAME: &str = "CuoTiData";
const DB_FILE: &str = "cuoti.db";

#[derive(Default)]
pub struct DbState(pub Mutex<Option<Connection>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageState {
    pub data_dir: String,
    pub default_dir: String,
    pub configured: bool,
    pub exists: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRecord {
    pub paper_id: i64,
    pub name: String,
    pub data: String,
}

/// 通用资源记录：题目原图 / 答案图等按名称存进 assets 表，随库单文件备份。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRecord {
    pub name: String,
    pub mime: String,
    pub label: String,
    /// base64 编码的原始字节
    pub data: String,
}

#[derive(Debug, Serialize, Deserialize, Default)]
struct StorageConfig {
    data_dir: String,
}

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(error)?;
    fs::create_dir_all(&dir).map_err(error)?;
    Ok(dir.join("storage.json"))
}

/// Windows：数据放在 exe 同级，保持「绿色便携」行为（拷走整个目录即搬家）。
/// 其他平台返回 None。
#[cfg(target_os = "windows")]
fn portable_data_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let parent = exe.parent()?;
    Some(parent.join(DATA_DIR_NAME))
}

#[cfg(not(target_os = "windows"))]
fn portable_data_dir() -> Option<PathBuf> {
    None
}

fn default_data_dir(app: &AppHandle) -> PathBuf {
    // macOS 上 exe 位于 .app/Contents/MacOS/ 内部：该目录对普通用户不可写，
    // 且写入会破坏代码签名导致下次启动被 Gatekeeper 拦截，因此必须用系统应用数据目录。
    if let Some(dir) = portable_data_dir() {
        if dir.is_dir() || fs::create_dir_all(&dir).is_ok() {
            return dir;
        }
    }
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(DATA_DIR_NAME))
        .unwrap_or_else(|_| PathBuf::from(DATA_DIR_NAME))
}

fn configured_dir(app: &AppHandle) -> Option<PathBuf> {
    let path = config_path(app).ok()?;
    let text = fs::read_to_string(path).ok()?;
    let config: StorageConfig = serde_json::from_str(&text).ok()?;
    if config.data_dir.trim().is_empty() {
        return None;
    }
    Some(PathBuf::from(config.data_dir))
}

fn resolve_dir(app: &AppHandle) -> PathBuf {
    configured_dir(app).unwrap_or_else(|| default_data_dir(app))
}

fn write_config(app: &AppHandle, dir: &Path) -> Result<(), String> {
    let config = StorageConfig {
        data_dir: dir.to_string_lossy().to_string(),
    };
    let text = serde_json::to_string_pretty(&config).map_err(error)?;
    let path = config_path(app)?;
    write_text_atomic(&path, &text)
}

fn write_text_atomic(path: &Path, text: &str) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入文件失败：{e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("替换文件失败：{e}"))
}

fn json_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.path())
                .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
                .collect()
        })
        .unwrap_or_default();
    files.sort_by_key(|path| {
        path.file_stem()
            .and_then(|stem| stem.to_str())
            .and_then(|stem| stem.parse::<i64>().ok())
            .unwrap_or(i64::MAX)
    });
    files
}

fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(error)?;
    for entry in fs::read_dir(src).map_err(error)? {
        let entry = entry.map_err(error)?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if entry.file_type().map_err(error)?.is_dir() {
            copy_dir_all(&path, &target)?;
        } else {
            fs::copy(&path, &target).map_err(error)?;
        }
    }
    Ok(())
}

fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0;
    for entry in entries.filter_map(|entry| entry.ok()) {
        let path = entry.path();
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            total += dir_size(&path);
        } else {
            total += entry.metadata().map(|meta| meta.len()).unwrap_or(0);
        }
    }
    total
}

fn has_data(dir: &Path) -> bool {
    if dir.join(DB_FILE).exists() {
        return true;
    }
    LEGACY_STORES.iter().any(|store| {
        fs::read_dir(dir.join(store))
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok())
                    .any(|e| e.path().extension().and_then(|x| x.to_str()) == Some("json"))
            })
            .unwrap_or(false)
    })
}

fn open_db(dir: &Path) -> Result<Connection, String> {
    fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    let conn = Connection::open(dir.join(DB_FILE)).map_err(|e| format!("打开数据库失败：{e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         CREATE TABLE IF NOT EXISTS records (
           store TEXT NOT NULL,
           id    INTEGER NOT NULL,
           doc   TEXT NOT NULL,
           PRIMARY KEY (store, id)
         );
         CREATE TABLE IF NOT EXISTS kv (
           key TEXT PRIMARY KEY,
           doc TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS assets (
           name  TEXT PRIMARY KEY,
           mime  TEXT NOT NULL,
           label TEXT NOT NULL,
           bytes BLOB NOT NULL
         );
         CREATE TABLE IF NOT EXISTS meta (
           k TEXT PRIMARY KEY,
           v TEXT NOT NULL
         );",
    )
    .map_err(|e| format!("初始化数据库失败：{e}"))?;
    migrate_legacy_json(&conn, dir)?;
    Ok(conn)
}

/// 把旧版 JSON 目录一次性导入 SQLite。已导入过（meta 里有标记）则直接返回。
fn migrate_legacy_json(conn: &Connection, dir: &Path) -> Result<(), String> {
    let done: Option<String> = conn
        .query_row("SELECT v FROM meta WHERE k = 'legacy_import'", [], |row| row.get(0))
        .optional()
        .map_err(error)?;
    if done.is_some() {
        return Ok(());
    }

    let mut imported = 0i64;
    for store in ["papers", "questions", "knowledge"] {
        let sub = dir.join(store);
        if !sub.is_dir() {
            continue;
        }
        for path in json_files(&sub) {
            let Ok(text) = fs::read_to_string(&path) else { continue };
            let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
            let id = value.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            if id <= 0 {
                continue;
            }
            let _ = conn.execute(
                "INSERT OR IGNORE INTO records (store, id, doc) VALUES (?1, ?2, ?3)",
                params![store, id, text],
            );
            imported += 1;
        }
    }

    // 设置表：旧版为 settings/app.json，doc 形如 { key, value }
    for path in json_files(&dir.join("settings")) {
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
        let Some(key) = value.get("key").and_then(|v| v.as_str()) else { continue };
        let _ = conn.execute(
            "INSERT OR IGNORE INTO kv (key, doc) VALUES (?1, ?2)",
            params![key, text],
        );
        imported += 1;
    }

    // 旧版原始试卷文件：files/<id>.pdf + <id>.json（含文件名）
    let legacy_files = dir.join("files");
    if legacy_files.is_dir() {
        for entry in fs::read_dir(&legacy_files).map_err(error)?.filter_map(|e| e.ok()) {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("pdf") {
                continue;
            }
            let Some(paper_id) = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .and_then(|stem| stem.parse::<i64>().ok())
            else {
                continue;
            };
            let label = fs::read_to_string(legacy_files.join(format!("{paper_id}.json")))
                .ok()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .and_then(|value| value.get("name").and_then(|n| n.as_str()).map(str::to_string))
                .unwrap_or_else(|| format!("试卷{paper_id}.pdf"));
            let Ok(bytes) = fs::read(&path) else { continue };
            let _ = conn.execute(
                "INSERT OR REPLACE INTO assets (name, mime, label, bytes) VALUES (?1, ?2, ?3, ?4)",
                params![format!("source:{paper_id}"), "application/pdf", label, bytes],
            );
            imported += 1;
        }
    }

    conn.execute(
        "INSERT OR REPLACE INTO meta (k, v) VALUES ('legacy_import', ?1)",
        params![imported.to_string()],
    )
    .map_err(error)?;
    Ok(())
}

fn with_conn<T>(
    app: &AppHandle,
    state: &DbState,
    run: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = state.0.lock().map_err(|_| "数据库繁忙，请重试".to_string())?;
    if guard.is_none() {
        let dir = resolve_dir(app);
        *guard = Some(open_db(&dir)?);
    }
    let conn = guard.as_ref().ok_or_else(|| "数据库未初始化".to_string())?;
    run(conn)
}

fn state_of(app: &AppHandle) -> StorageState {
    let default_dir = default_data_dir(app);
    let configured = configured_dir(app);
    let data_dir = configured.clone().unwrap_or_else(|| default_dir.clone());
    StorageState {
        data_dir: data_dir.to_string_lossy().to_string(),
        default_dir: default_dir.to_string_lossy().to_string(),
        configured: configured.is_some(),
        exists: data_dir.exists(),
    }
}

#[tauri::command]
pub fn storage_state(app: AppHandle) -> StorageState {
    state_of(&app)
}

#[tauri::command]
pub fn storage_change_dir(
    app: AppHandle,
    state: State<'_, DbState>,
    new_dir: String,
) -> Result<StorageState, String> {
    let target = PathBuf::from(new_dir.trim());
    if target.as_os_str().is_empty() {
        return Err("请选择有效的存储目录".to_string());
    }

    let current = configured_dir(&app);
    if current.as_ref() != Some(&target) {
        // 先关闭连接（WAL 落盘），否则复制出去的数据库可能缺最近的写入
        {
            let mut guard = state.0.lock().map_err(|_| "数据库繁忙，请重试".to_string())?;
            if let Some(conn) = guard.take() {
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                drop(conn);
            }
        }
        if !has_data(&target) {
            if let Some(source) = current.as_ref().filter(|dir| dir.exists()) {
                let source_canon = source.canonicalize().unwrap_or_else(|_| source.clone());
                let target_canon = target.canonicalize().unwrap_or_else(|_| target.clone());
                if target_canon.starts_with(&source_canon) || source_canon.starts_with(&target_canon) {
                    return Err("新目录不能与当前数据目录相互包含".to_string());
                }
                copy_dir_all(source, &target)?;
            }
        }
        fs::create_dir_all(&target).map_err(|e| format!("创建目录失败：{e}"))?;
        write_config(&app, &target)?;
    } else {
        fs::create_dir_all(&target).map_err(|e| format!("创建目录失败：{e}"))?;
    }

    Ok(state_of(&app))
}

#[tauri::command]
pub fn storage_size(app: AppHandle) -> u64 {
    dir_size(&resolve_dir(&app))
}

#[tauri::command]
pub fn storage_open_dir(app: AppHandle) -> Result<(), String> {
    let dir = resolve_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败：{e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败：{e}"))?;
    }

    Ok(())
}

fn store_rows(conn: &Connection, store: &str) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare("SELECT doc FROM records WHERE store = ?1 ORDER BY id")
        .map_err(error)?;
    let rows = stmt
        .query_map(params![store], |row| row.get::<_, String>(0))
        .map_err(error)?;
    let mut out = Vec::new();
    for row in rows {
        let text = row.map_err(error)?;
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            out.push(value);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn store_get_all(
    app: AppHandle,
    state: State<'_, DbState>,
    store: String,
) -> Result<Vec<Value>, String> {
    with_conn(&app, &state, |conn| {
        if store == "settings" {
            let mut stmt = conn.prepare("SELECT doc FROM kv ORDER BY key").map_err(error)?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(error)?;
            let mut out = Vec::new();
            for row in rows {
                let text = row.map_err(error)?;
                if let Ok(value) = serde_json::from_str::<Value>(&text) {
                    out.push(value);
                }
            }
            return Ok(out);
        }
        store_rows(conn, &store)
    })
}

fn key_text(key: &Value) -> Result<String, String> {
    match key {
        Value::String(value) => Ok(value.clone()),
        Value::Number(value) => Ok(value.to_string()),
        _ => Err("非法的记录标识".to_string()),
    }
}

#[tauri::command]
pub fn store_get(
    app: AppHandle,
    state: State<'_, DbState>,
    store: String,
    key: Value,
) -> Result<Option<Value>, String> {
    let key_text = key_text(&key)?;
    with_conn(&app, &state, |conn| {
        if store == "settings" {
            let text: Option<String> = conn
                .query_row(
                    "SELECT doc FROM kv WHERE key = ?1",
                    params![key_text],
                    |row| row.get(0),
                )
                .optional()
                .map_err(error)?;
            return Ok(text.and_then(|t| serde_json::from_str::<Value>(&t).ok()));
        }
        let id: i64 = key_text.parse().map_err(|_| "非法的记录标识".to_string())?;
        let text: Option<String> = conn
            .query_row(
                "SELECT doc FROM records WHERE store = ?1 AND id = ?2",
                params![store, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(error)?;
        Ok(text.and_then(|t| serde_json::from_str::<Value>(&t).ok()))
    })
}

#[tauri::command]
pub fn store_put(
    app: AppHandle,
    state: State<'_, DbState>,
    store: String,
    value: Value,
) -> Result<i64, String> {
    with_conn(&app, &state, |conn| {
        let mut row = value;
        let Some(object) = row.as_object_mut() else {
            return Err("数据格式不正确".to_string());
        };

        if store == "settings" {
            let key = object
                .get("key")
                .and_then(|value| value.as_str())
                .ok_or_else(|| "设置缺少 key".to_string())?
                .to_string();
            let text = serde_json::to_string(&row).map_err(error)?;
            conn.execute(
                "INSERT INTO kv (key, doc) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET doc = excluded.doc",
                params![key, text],
            )
            .map_err(error)?;
            return Ok(0);
        }

        let mut id = object.get("id").and_then(|value| value.as_i64()).unwrap_or(0);
        if id <= 0 {
            id = conn
                .query_row(
                    "SELECT COALESCE(MAX(id), 0) + 1 FROM records WHERE store = ?1",
                    params![store],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(error)?;
        }
        object.insert("id".to_string(), json!(id));
        let text = serde_json::to_string(&row).map_err(error)?;
        conn.execute(
            "INSERT INTO records (store, id, doc) VALUES (?1, ?2, ?3)
             ON CONFLICT(store, id) DO UPDATE SET doc = excluded.doc",
            params![store, id, text],
        )
        .map_err(error)?;
        Ok(id)
    })
}

#[tauri::command]
pub fn store_remove(
    app: AppHandle,
    state: State<'_, DbState>,
    store: String,
    key: Value,
) -> Result<(), String> {
    let key_text = key_text(&key)?;
    with_conn(&app, &state, |conn| {
        if store == "settings" {
            conn.execute("DELETE FROM kv WHERE key = ?1", params![key_text])
                .map_err(error)?;
            return Ok(());
        }
        let id: i64 = key_text.parse().map_err(|_| "非法的记录标识".to_string())?;
        conn.execute(
            "DELETE FROM records WHERE store = ?1 AND id = ?2",
            params![store, id],
        )
        .map_err(error)?;
        Ok(())
    })
}

#[tauri::command]
pub fn store_clear(
    app: AppHandle,
    state: State<'_, DbState>,
    store: String,
) -> Result<(), String> {
    with_conn(&app, &state, |conn| {
        if store == "settings" {
            conn.execute("DELETE FROM kv", []).map_err(error)?;
            return Ok(());
        }
        conn.execute("DELETE FROM records WHERE store = ?1", params![store])
            .map_err(error)?;
        if store == "files" {
            conn.execute("DELETE FROM assets", []).map_err(error)?;
        }
        Ok(())
    })
}

/// 原始试卷文件（PDF/DOCX）以 BLOB 存库，随数据库单文件备份，不再散落在目录里。
#[tauri::command]
pub fn file_save(
    app: AppHandle,
    state: State<'_, DbState>,
    paper_id: i64,
    name: String,
    data_base64: String,
) -> Result<(), String> {
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("文件数据解码失败：{e}"))?;
    let mime = if name.to_ascii_lowercase().ends_with(".docx") {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    } else {
        "application/pdf"
    };
    with_conn(&app, &state, |conn| {
        conn.execute(
            "INSERT INTO assets (name, mime, label, bytes) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(name) DO UPDATE SET mime = excluded.mime, label = excluded.label, bytes = excluded.bytes",
            params![format!("source:{paper_id}"), mime, name, bytes],
        )
        .map_err(error)?;
        Ok(())
    })
}

#[tauri::command]
pub fn file_read(
    app: AppHandle,
    state: State<'_, DbState>,
    paper_id: i64,
) -> Result<Option<FileRecord>, String> {
    with_conn(&app, &state, |conn| {
        let row: Option<(String, Vec<u8>)> = conn
            .query_row(
                "SELECT label, bytes FROM assets WHERE name = ?1",
                params![format!("source:{paper_id}")],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(error)?;
        Ok(row.map(|(label, bytes)| FileRecord {
            paper_id,
            name: label,
            data: STANDARD.encode(bytes),
        }))
    })
}

#[tauri::command]
pub fn file_remove(
    app: AppHandle,
    state: State<'_, DbState>,
    paper_id: i64,
) -> Result<(), String> {
    with_conn(&app, &state, |conn| {
        conn.execute(
            "DELETE FROM assets WHERE name = ?1",
            params![format!("source:{paper_id}")],
        )
        .map_err(error)?;
        Ok(())
    })
}

/// 写入（或覆盖）一个图片/文件资源。
#[tauri::command]
pub fn asset_put(
    app: AppHandle,
    state: State<'_, DbState>,
    name: String,
    mime: String,
    label: String,
    data_base64: String,
) -> Result<(), String> {
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("资源数据解码失败：{e}"))?;
    with_conn(&app, &state, |conn| {
        conn.execute(
            "INSERT INTO assets (name, mime, label, bytes) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(name) DO UPDATE SET mime = excluded.mime, label = excluded.label, bytes = excluded.bytes",
            params![name, mime, label, bytes],
        )
        .map_err(error)?;
        Ok(())
    })
}

#[tauri::command]
pub fn asset_get(
    app: AppHandle,
    state: State<'_, DbState>,
    name: String,
) -> Result<Option<AssetRecord>, String> {
    with_conn(&app, &state, |conn| {
        let row: Option<(String, String, Vec<u8>)> = conn
            .query_row(
                "SELECT mime, label, bytes FROM assets WHERE name = ?1",
                params![name],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(error)?;
        Ok(row.map(|(mime, label, bytes)| AssetRecord {
            name: name.clone(),
            mime,
            label,
            data: STANDARD.encode(bytes),
        }))
    })
}

#[tauri::command]
pub fn asset_remove(app: AppHandle, state: State<'_, DbState>, name: String) -> Result<(), String> {
    with_conn(&app, &state, |conn| {
        conn.execute("DELETE FROM assets WHERE name = ?1", params![name])
            .map_err(error)?;
        Ok(())
    })
}

/// 按名称前缀列出资源（题目图片统一用 `qimg:` 前缀；不含试卷原文 `source:`）。
#[tauri::command]
pub fn asset_list(
    app: AppHandle,
    state: State<'_, DbState>,
    prefix: String,
) -> Result<Vec<AssetRecord>, String> {
    with_conn(&app, &state, |conn| {
        let escaped = prefix
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("{escaped}%");
        let mut stmt = conn
            .prepare("SELECT name, mime, label, bytes FROM assets WHERE name LIKE ?1 ESCAPE '\\'")
            .map_err(error)?;
        let rows = stmt
            .query_map(params![pattern], |row| {
                let name: String = row.get(0)?;
                let mime: String = row.get(1)?;
                let label: String = row.get(2)?;
                let bytes: Vec<u8> = row.get(3)?;
                Ok(AssetRecord {
                    name,
                    mime,
                    label,
                    data: STANDARD.encode(bytes),
                })
            })
            .map_err(error)?;
        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(error)?);
        }
        Ok(list)
    })
}

#[tauri::command]
pub fn write_file_at(path: String, data_base64: String) -> Result<(), String> {
    let target = PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err("未选择保存路径".to_string());
    }
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("文件数据解码失败：{e}"))?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(error)?;
    }
    fs::write(&target, bytes).map_err(|e| format!("写入文件失败：{e}"))
}
