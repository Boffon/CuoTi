//! AI 接口请求通道。
//!
//! WebView 里的 fetch 受同源策略约束：桌面端页面来源是 `http://tauri.localhost`，
//! Ollama / LM Studio / vLLM 等本地服务默认不对这个来源开放 CORS，
//! 预检请求直接被拒，前端只能拿到一句 `Failed to fetch`。
//! 因此桌面端的 AI 请求统一走 Rust：不受 CORS 约束，本地地址还会绕过系统代理，
//! 避免 Clash 之类的全局代理把 127.0.0.1 的请求转发出去导致连接失败。
//!
//! 命令只负责「发请求、把状态码与正文原样带回」，错误文案与业务判断留在前端。

use std::net::IpAddr;
use std::time::{Duration, Instant};

use reqwest::blocking::Client;
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};

/// 请求体上限：识图请求里带的是 base64 图片，几 MB 很正常；超过 64MB 直接拒绝
const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;
/// 前端总会显式传超时，这里只是兜底
const DEFAULT_TIMEOUT_MS: u64 = 120_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHttpRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHttpResponse {
    pub status: u16,
    pub body: String,
    pub elapsed_ms: u64,
}

/// 错误串格式：`code|人话`，前端按 code 给出对症提示
fn fail(code: &str, message: impl std::fmt::Display) -> String {
    format!("{code}|{message}")
}

/// 本机 / 局域网地址：这类请求不应该走系统代理
fn is_local_host(url: &Url) -> bool {
    let Some(raw) = url.host_str() else {
        return false;
    };
    let host = raw.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return true;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Err(_) => false,
    }
}

fn send_blocking(request: AiHttpRequest) -> Result<AiHttpResponse, String> {
    let timeout = Duration::from_millis(request.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(1_000, 900_000));
    let url = Url::parse(request.url.trim()).map_err(|e| fail("request", format!("接口地址格式不正确：{e}")))?;
    let local = is_local_host(&url);
    let method = Method::from_bytes(request.method.trim().to_uppercase().as_bytes())
        .map_err(|e| fail("request", format!("不支持的请求方法：{e}")))?;

    // 本地服务连不上通常是没启动，5 秒足够判断；远端给 20 秒建立连接
    let connect_timeout = Duration::from_secs(if local { 5 } else { 20 }).min(timeout);
    let mut builder = Client::builder()
        .timeout(timeout)
        .connect_timeout(connect_timeout)
        .redirect(reqwest::redirect::Policy::limited(5));
    if local {
        builder = builder.no_proxy();
    }
    let client = builder
        .build()
        .map_err(|e| fail("connect", format!("初始化网络客户端失败：{e}")))?;

    let mut call = client.request(method, url);
    for (name, value) in &request.headers {
        call = call.header(name.as_str(), value.as_str());
    }
    if let Some(body) = request.body {
        if body.len() > MAX_BODY_BYTES {
            return Err(fail("request", format!("请求体过大（{} MB），请缩小图片后重试", body.len() / 1_048_576)));
        }
        call = call.body(body);
    }

    let started = Instant::now();
    let response = call.send().map_err(|e| {
        if e.is_timeout() {
            fail("timeout", "请求超时")
        } else if e.is_connect() {
            fail("connect", if local { "无法连接本地模型服务" } else { "无法连接到 AI 接口" })
        } else {
            fail("request", e.to_string())
        }
    })?;

    let status = response.status().as_u16();
    let body = response.text().map_err(|e| {
        if e.is_timeout() {
            fail("timeout", "读取响应超时")
        } else {
            fail("request", format!("读取响应内容失败：{e}"))
        }
    })?;

    Ok(AiHttpResponse {
        status,
        body,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn ai_request(request: AiHttpRequest) -> Result<AiHttpResponse, String> {
    // blocking 客户端不能跑在 tokio 的 worker 上，放到专门的阻塞线程池
    tauri::async_runtime::spawn_blocking(move || send_blocking(request))
        .await
        .map_err(|e| fail("request", format!("网络线程异常：{e}")))?
}
