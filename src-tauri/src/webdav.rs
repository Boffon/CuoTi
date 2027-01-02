//! WebDAV 传输通道。
//!
//! WebView 里的 fetch 会受同源策略限制（WebDAV 服务器一般不会给任意来源开 CORS），
//! 因此桌面端的同步请求统一走 Rust 侧：不受浏览器 CORS 约束，也不需要在远端配置。
//! 命令只做「发一个 HTTP 请求、把状态码/头/字节原样带回」，不解析 WebDAV 语义，
//! 业务判断（合并、冲突、提示文案）全部留在前端，便于单测。

use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::blocking::Client;
use reqwest::Method;
use serde::{Deserialize, Serialize};

/// 单次请求体上限：同步快照把题目原图 / 答案图内联成 dataURL，题库大了会有几十上百 MB。
/// 客户端的这张快照能把 184 题（图片约 49MB）放大到约 70MB，所以上限放宽到 256MB，
/// 仍保留上限避免超大请求把内存翻倍后直接拖垮进程；超过时提示精简题库。
const MAX_BODY_BYTES: usize = 256 * 1024 * 1024;
// 前端一定会显式传 timeoutMs（设置里可选 30/60/120 秒），这里只是兜底；
// 30 秒对「整份含图片的快照」偏紧，兜底放宽到 60 秒
const DEFAULT_TIMEOUT_MS: u64 = 60_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebdavRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    /// 自签名证书的 NAS / 私有云盘常见；仅用户显式勾选时生效
    #[serde(default)]
    pub insecure: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebdavResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body_base64: String,
    pub elapsed_ms: u64,
}

/// 错误串格式：`code|人话`。前端按 code 分类提示，不依赖 volatile 的底层文案。
fn fail(code: &str, message: impl std::fmt::Display) -> String {
    format!("{code}|{message}")
}

/// 解码 base64 请求体并检查单次上限。
/// 超限归到 `too-large`，前端会给出「精简题库 / 调大服务器上传上限」的提示，而不是笼统的网络错误。
fn decode_body_with_limit(text: &str, limit: usize) -> Result<Vec<u8>, String> {
    let bytes = STANDARD
        .decode(text.as_bytes())
        .map_err(|e| fail("request", format!("请求体编码不正确：{e}")))?;
    if bytes.len() > limit {
        return Err(fail(
            "too-large",
            format!(
                "请求体过大（{} MB，单次上限 {} MB）：请压缩题目图片或拆分题库后再同步",
                bytes.len() / 1_048_576,
                limit / 1_048_576
            ),
        ));
    }
    Ok(bytes)
}

fn decode_body(text: &str) -> Result<Vec<u8>, String> {
    decode_body_with_limit(text, MAX_BODY_BYTES)
}

fn send_blocking(request: WebdavRequest) -> Result<WebdavResponse, String> {
    let timeout = Duration::from_millis(request.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(1_000, 600_000));
    let method = Method::from_bytes(request.method.trim().to_uppercase().as_bytes())
        .map_err(|e| fail("request", format!("不支持的请求方法：{e}")))?;

    let client = Client::builder()
        .timeout(timeout)
        .connect_timeout(timeout)
        .danger_accept_invalid_certs(request.insecure)
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|e| fail("connect", format!("初始化网络客户端失败：{e}")))?;

    let body = match request.body_base64 {
        Some(text) if !text.is_empty() => Some(decode_body(&text)?),
        _ => None,
    };

    let mut builder = client.request(method, request.url.as_str());
    for (name, value) in &request.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    if let Some(bytes) = body {
        builder = builder.body(bytes);
    }

    let started = Instant::now();
    let response = builder.send().map_err(|e| {
        if e.is_timeout() {
            fail("timeout", "请求超时")
        } else if e.is_connect() {
            fail("connect", "无法连接到服务器")
        } else if e.is_redirect() {
            fail("redirect", "服务器重定向次数过多")
        } else {
            fail("request", e.to_string())
        }
    })?;

    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_string(),
                value.to_str().unwrap_or_default().to_string(),
            )
        })
        .collect::<Vec<_>>();
    let bytes = response
        .bytes()
        .map_err(|e| fail("request", format!("读取响应内容失败：{e}")))?;

    Ok(WebdavResponse {
        status,
        headers,
        body_base64: STANDARD.encode(bytes),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn webdav_request(request: WebdavRequest) -> Result<WebdavResponse, String> {
    // blocking 客户端不能跑在 tokio 的 worker 上，放到专门的阻塞线程池
    tauri::async_runtime::spawn_blocking(move || send_blocking(request))
        .await
        .map_err(|e| fail("request", format!("网络线程异常：{e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_small_body() {
        assert_eq!(decode_body("aGVsbG8=").unwrap(), b"hello");
    }

    #[test]
    fn rejects_invalid_base64_as_request_error() {
        let err = decode_body("@@@").unwrap_err();
        assert!(err.starts_with("request|"), "{err}");
    }

    #[test]
    fn body_over_limit_reports_too_large_with_cap() {
        // "aGVsbG8=" 解码后 5 字节，限制 4 字节即触发；用 4MB 当“上限”避免真实分配
        let err = decode_body_with_limit("aGVsbG8=", 4).unwrap_err();
        assert!(err.starts_with("too-large|"), "{err}");
        assert!(err.contains("请求体过大"), "{err}");
        assert!(err.contains("上限"), "{err}");
    }

    #[test]
    fn default_cap_allows_snapshots_up_to_256mb() {
        assert_eq!(MAX_BODY_BYTES, 256 * 1024 * 1024);
    }
}
