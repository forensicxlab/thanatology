//! Provider model catalogs are metadata-only native requests. No case content is sent.
use crate::AiConfig;
use anyhow::{anyhow, bail, Context, Result};
use exhume_agent::{
    auth::{self, AccountModel, AuthMode},
    config::AgentConfig,
};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashSet, io::Read, time::Duration};
use tauri::{AppHandle, Manager};

const MAX_CATALOG_BYTES: usize = 2 * 1024 * 1024;
const MAX_MODELS: usize = 4096;
const MAX_PAGES: usize = 16;

#[derive(Deserialize)]
struct SavedSelection {
    provider: String,
    endpoint: String,
    #[serde(default)]
    auth_mode: AuthMode,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum CatalogKind {
    OpenAi,
    Mistral,
    Claude,
    Ollama,
}

pub(crate) fn normalized_endpoint(endpoint: &str) -> Result<String> {
    let endpoint = endpoint.trim();
    let url =
        reqwest::Url::parse(endpoint).context("Model discovery needs a valid endpoint URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        bail!("Model endpoint must be HTTP(S) without credentials, query parameters or a fragment");
    }
    Ok(url.to_string().trim_end_matches('/').to_string())
}

fn saved_key_matches(config: &AiConfig, saved: &SavedSelection) -> Result<bool> {
    Ok(config.auth_mode == AuthMode::ApiKey
        && saved.auth_mode == AuthMode::ApiKey
        && config.provider == saved.provider
        && normalized_endpoint(&config.endpoint)? == normalized_endpoint(&saved.endpoint)?)
}

fn resolve_key(
    config: &AiConfig,
    saved: Option<&SavedSelection>,
    allow_credential_access: bool,
    load: impl FnOnce(&str) -> Result<Option<String>>,
) -> Result<Option<String>> {
    if !config.api_key.trim().is_empty() {
        return Ok(Some(config.api_key.clone()));
    }
    if matches!(config.provider.as_str(), "ollama" | "copilot") {
        return Ok(None);
    }
    let saved = saved.ok_or_else(|| {
        anyhow!("Enter an API key for this connection or save its settings before loading models")
    })?;
    if !saved_key_matches(config, saved)? {
        bail!(
            "The provider or endpoint differs from the saved connection. Enter an API key explicitly for this connection; the saved key will not be sent to a different destination."
        );
    }
    if !allow_credential_access {
        bail!(
            "credential_access_required: Allow credential-store access to load this connection's models"
        );
    }
    let key = load(&format!("thanatology:{}", config.provider))?
        .filter(|key| !key.trim().is_empty())
        .ok_or_else(|| {
            anyhow!(
                "No saved API key is available for this connection. Enter one to load its models."
            )
        })?;
    Ok(Some(key))
}

fn read_saved_selection(app: &AppHandle) -> Result<Option<SavedSelection>> {
    let path = app.path().app_local_data_dir()?.join("ai_config.json");
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => bail!("Cannot read the saved connection settings"),
    };
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > 1024 * 1024 {
        bail!("Saved connection settings exceed the size bound");
    }
    // Deserialize only connection metadata; legacy embedded keys are never returned here.
    Ok(Some(
        serde_json::from_slice(&bytes).context("Saved connection settings are invalid")?,
    ))
}

fn model_endpoint(config: &AiConfig) -> Result<(String, CatalogKind)> {
    let base = normalized_endpoint(&config.endpoint)?;
    let (base, kind) = match config.provider.as_str() {
        "openai" => (base, CatalogKind::OpenAi),
        "mistral" => (base, CatalogKind::Mistral),
        "claude" | "anthropic" => (base, CatalogKind::Claude),
        "ollama" => {
            let mut url = reqwest::Url::parse(&base)?;
            if url.path().trim_matches('/').is_empty() {
                url.set_path("/api");
            }
            (
                url.to_string().trim_end_matches('/').to_string(),
                CatalogKind::Ollama,
            )
        }
        "copilot" => {
            let agent = AgentConfig {
                provider: "copilot".into(),
                model: String::new(),
                endpoint: base,
                api_key: String::new(),
                auth_mode: AuthMode::ApiKey,
                account_id: None,
                runtime_path: None,
                llm_endpoint: None,
                image_endpoint: None,
                audio_endpoint: None,
            };
            (agent.copilot_llm_endpoint()?, CatalogKind::OpenAi)
        }
        _ => bail!("Model discovery is unsupported for the selected provider"),
    };
    Ok((
        format!(
            "{}/{}",
            base.trim_end_matches('/'),
            if kind == CatalogKind::Ollama {
                "tags"
            } else {
                "models"
            }
        ),
        kind,
    ))
}

#[tauri::command]
pub async fn list_agent_models(
    config: AiConfig,
    allow_credential_access: Option<bool>,
    app: AppHandle,
) -> Result<Vec<AccountModel>, String> {
    tokio::time::timeout(
        Duration::from_secs(45),
        list_models(config, &app, allow_credential_access.unwrap_or(false)),
    )
    .await
    .map_err(|_| "Model discovery timed out; no model selection was changed".to_string())?
    .map_err(|error| error.to_string())
}
async fn list_models(
    config: AiConfig,
    app: &AppHandle,
    allow_credential_access: bool,
) -> Result<Vec<AccountModel>> {
    if config.auth_mode == AuthMode::Subscription {
        let id = config
            .account_id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
            .ok_or_else(|| {
                anyhow!("Connect and select a provider account before loading models")
            })?;
        return match config.provider.as_str() {
            "openai" if allow_credential_access => auth::chatgpt_models(id).await,
            "openai" => auth::chatgpt_models_cached(id).await,
            "mistral" if allow_credential_access => auth::mistral_models(id).await,
            "mistral" => bail!(
                "credential_access_required: Allow credential-store access to load this account's models"
            ),
            "claude" | "anthropic" => bail!(
                "Claude account inference and model selection are unavailable until its native runtime can attest that managed startup hooks and plugins are disabled. Use a separately selected Claude API-key connection; no fallback was attempted."
            ),
            _ => bail!("Account model discovery is unsupported for this provider"),
        };
    }
    let (endpoint, kind) = model_endpoint(&config)?;
    let app = app.clone();
    // A credential-store prompt must not block the async model-discovery deadline.
    let key = tokio::task::spawn_blocking(move || {
        let _guard = crate::AI_CONFIG_LOCK
            .lock()
            .map_err(|_| anyhow!("AI configuration is unavailable"))?;
        let saved = if config.api_key.trim().is_empty()
            && !matches!(config.provider.as_str(), "ollama" | "copilot")
        {
            read_saved_selection(&app)?
        } else {
            None
        };
        resolve_key(&config, saved.as_ref(), allow_credential_access, |_| {
            let path = app.path().app_local_data_dir()?.join("ai_config.json");
            crate::load_saved_api_key_at_path(&path, &config).map_err(anyhow::Error::msg)
        })
    })
    .await
    .context("Credential lookup could not finish")??;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()?;
    fetch_catalog(&client, &endpoint, kind, key.as_deref()).await
}

async fn read_catalog(mut response: reqwest::Response) -> Result<Value> {
    if !response.status().is_success() {
        bail!(
            "Model discovery failed (HTTP {}); no fallback attempted",
            response.status().as_u16()
        );
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_CATALOG_BYTES as u64)
    {
        bail!("Model catalog exceeds the 2 MiB response bound");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .context("Model catalog response was interrupted")?
    {
        if bytes.len() + chunk.len() > MAX_CATALOG_BYTES {
            bail!("Model catalog exceeds the 2 MiB response bound");
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).context("Provider returned an invalid model catalog")
}

fn parse_catalog(value: &Value, kind: CatalogKind) -> Result<Vec<AccountModel>> {
    if value.get("error").is_some_and(|error| !error.is_null()) {
        bail!("Provider reported an error while listing models");
    }
    let entries = if kind == CatalogKind::Ollama {
        value["models"].as_array()
    } else {
        value["data"].as_array().or_else(|| {
            (kind == CatalogKind::Mistral)
                .then(|| value.as_array())
                .flatten()
        })
    }
    .ok_or_else(|| anyhow!("Provider model catalog format is invalid"))?;
    if entries.len() > MAX_MODELS {
        bail!("Model catalog exceeds the model-count bound");
    }
    let mut models = Vec::new();
    for entry in entries {
        // Exclude only explicit incompatibility, never guess a model's behavior from its ID.
        if entry["archived"] == true
            || entry["lifecycle"] == "retired"
            || entry["capabilities"]["completion_chat"] == false
        {
            continue;
        }
        if kind == CatalogKind::Ollama
            && entry["capabilities"]
                .as_array()
                .is_some_and(|capabilities| {
                    !capabilities
                        .iter()
                        .any(|capability| capability == "completion")
                })
        {
            continue;
        }
        let id = if kind == CatalogKind::Ollama {
            entry["model"]
                .as_str()
                .filter(|id| !id.is_empty())
                .or_else(|| entry["name"].as_str())
        } else {
            entry["id"].as_str()
        }
        .filter(|id| !id.trim().is_empty() && id.len() <= 1024)
        .ok_or_else(|| anyhow!("Provider model catalog contains an invalid model identifier"))?;
        let display_name = entry["display_name"]
            .as_str()
            .or_else(|| entry["name"].as_str())
            .filter(|name| !name.trim().is_empty())
            .unwrap_or(id);
        if display_name.len() > 4096 {
            bail!("Provider model display name exceeds the size bound");
        }
        models.push(AccountModel {
            id: id.to_string(),
            display_name: display_name.to_string(),
        });
    }
    Ok(models)
}

fn next_cursor(
    value: &Value,
    kind: CatalogKind,
    seen: &mut HashSet<String>,
) -> Result<Option<String>> {
    if kind != CatalogKind::Claude {
        return Ok(None);
    }
    let more = value["has_more"]
        .as_bool()
        .ok_or_else(|| anyhow!("Claude model catalog omitted pagination status"))?;
    if !more {
        return Ok(None);
    }
    let cursor = value["last_id"]
        .as_str()
        .filter(|id| !id.trim().is_empty() && id.len() <= 1024)
        .ok_or_else(|| anyhow!("Claude model catalog omitted its next-page cursor"))?;
    if !seen.insert(cursor.to_string()) {
        bail!("Claude model catalog repeated a pagination cursor");
    }
    Ok(Some(cursor.to_string()))
}

async fn fetch_catalog(
    client: &reqwest::Client,
    endpoint: &str,
    kind: CatalogKind,
    key: Option<&str>,
) -> Result<Vec<AccountModel>> {
    let mut models = Vec::new();
    let mut ids = HashSet::new();
    let mut cursors = HashSet::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let mut url = reqwest::Url::parse(endpoint)?;
        if kind == CatalogKind::Claude {
            url.query_pairs_mut().append_pair("limit", "100");
            if let Some(cursor) = &cursor {
                url.query_pairs_mut().append_pair("after_id", cursor);
            }
        }
        let mut request = client.get(url);
        if let Some(key) = key {
            request = if kind == CatalogKind::Claude {
                request
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01")
            } else {
                request.bearer_auth(key)
            };
        }
        // Do not include provider response bodies or request errors with secret headers in UI errors.
        let response = request
            .send()
            .await
            .map_err(|_| anyhow!("Could not reach the configured model catalog"))?;
        let value = read_catalog(response).await?;
        for model in parse_catalog(&value, kind)? {
            if ids.insert(model.id.clone()) {
                models.push(model);
            }
            if models.len() > MAX_MODELS {
                bail!("Model catalog exceeds the model-count bound");
            }
        }
        cursor = next_cursor(&value, kind, &mut cursors)?;
        if cursor.is_none() {
            return Ok(models);
        }
    }
    bail!("Model catalog exceeds the pagination bound; no partial catalog accepted")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn config() -> AiConfig {
        serde_json::from_value(json!({"provider":"openai","endpoint":"https://api.openai.com/v1","api_key":"","model":"","enable_text_specialist":false,"enable_image_specialist":false,"enable_audio_specialist":false})).unwrap()
    }
    #[test]
    fn saved_keys_are_bound_to_provider_and_normalized_endpoint() {
        let mut requested = config();
        let saved = SavedSelection {
            provider: "openai".into(),
            endpoint: "https://API.OPENAI.COM:443/v1/".into(),
            auth_mode: AuthMode::ApiKey,
        };
        assert_eq!(
            resolve_key(&requested, Some(&saved), true, |profile| {
                assert_eq!(profile, "thanatology:openai");
                Ok(Some("saved-secret".into()))
            })
            .unwrap()
            .as_deref(),
            Some("saved-secret")
        );
        requested.endpoint = "https://other.invalid/v1".into();
        assert!(resolve_key(&requested, Some(&saved), true, |_| panic!(
            "must not load a mismatched credential"
        ))
        .is_err());
        requested.api_key = "explicit-key".into();
        assert_eq!(
            resolve_key(&requested, None, true, |_| panic!(
                "must not load stored key"
            ))
            .unwrap()
            .as_deref(),
            Some("explicit-key")
        );
        requested.api_key.clear();
        requested.endpoint = config().endpoint;
        requested.provider = "mistral".into();
        assert!(resolve_key(&requested, Some(&saved), true, |_| panic!(
            "must not cross providers"
        ))
        .is_err());
    }
    #[test]
    fn automatic_model_discovery_never_loads_saved_api_credentials() {
        let mut requested = config();
        let saved = SavedSelection {
            provider: requested.provider.clone(),
            endpoint: requested.endpoint.clone(),
            auth_mode: AuthMode::ApiKey,
        };
        let error = resolve_key(&requested, Some(&saved), false, |_| {
            panic!("automatic discovery must not open the credential store")
        })
        .unwrap_err();
        assert!(error.to_string().starts_with("credential_access_required:"));

        requested.api_key = "explicit-key".into();
        assert_eq!(
            resolve_key(&requested, None, false, |_| {
                panic!("explicit credentials need no credential-store access")
            })
            .unwrap()
            .as_deref(),
            Some("explicit-key")
        );

        requested.api_key.clear();
        requested.provider = "ollama".into();
        assert!(resolve_key(&requested, None, false, |_| {
            panic!("local discovery needs no credential-store access")
        })
        .unwrap()
        .is_none());
    }
    #[test]
    fn preserves_catalog_ids_and_order_and_filters_explicit_incompatibility() {
        let value = json!({"data":[{"id":"second","name":"Second","capabilities":{"completion_chat":true}},{"id":"embedding","capabilities":{"completion_chat":false}},{"id":"first"},{"id":"old","archived":true}]});
        let models = parse_catalog(&value, CatalogKind::Mistral).unwrap();
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["second", "first"]
        );
        assert_eq!(models[0].display_name, "Second");
        let value = json!({"models":[{"name":"llama:latest","model":"llama:latest"},{"name":"embedding","capabilities":["embedding"]}]});
        assert_eq!(parse_catalog(&value, CatalogKind::Ollama).unwrap().len(), 1);
        assert!(parse_catalog(&json!({"data":[{}]}), CatalogKind::OpenAi).is_err());
        assert!(parse_catalog(
            &json!({"error":"unauthorized","data":[]}),
            CatalogKind::OpenAi
        )
        .is_err());
    }
    #[test]
    fn claude_pagination_requires_progress_and_explicit_completion() {
        let mut seen = HashSet::new();
        let page = json!({"has_more":true,"last_id":"cursor"});
        assert_eq!(
            next_cursor(&page, CatalogKind::Claude, &mut seen)
                .unwrap()
                .as_deref(),
            Some("cursor")
        );
        assert!(next_cursor(&page, CatalogKind::Claude, &mut seen).is_err());
        assert!(next_cursor(&json!({"has_more":true}), CatalogKind::Claude, &mut seen).is_err());
        assert!(next_cursor(&json!({}), CatalogKind::Claude, &mut seen).is_err());
        assert!(
            next_cursor(&json!({"has_more":false}), CatalogKind::Claude, &mut seen)
                .unwrap()
                .is_none()
        );
    }
    #[test]
    fn local_service_catalogs_use_the_same_destination_as_inference() {
        let mut c = config();
        c.provider = "ollama".into();
        c.endpoint = "http://localhost:11434".into();
        assert_eq!(
            model_endpoint(&c).unwrap().0,
            "http://localhost:11434/api/tags"
        );
        c.endpoint = "http://localhost:11434/api/".into();
        assert_eq!(
            model_endpoint(&c).unwrap().0,
            "http://localhost:11434/api/tags"
        );
        c.provider = "copilot".into();
        c.endpoint = "http://localhost".into();
        assert_eq!(
            model_endpoint(&c).unwrap().0,
            "http://localhost:8000/v1/models"
        );
        assert!(normalized_endpoint("https://user:secret@example.test/v1").is_err());
        assert!(normalized_endpoint("https://example.test/v1?api_key=secret").is_err());
    }
}
