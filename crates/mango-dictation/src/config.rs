use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::DictationError;

pub const CONFIG_FILE_NAME: &str = "dictation.toml";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HotkeySpec {
    Modifier {
        key: ModifierKey,
    },
    Combo {
        modifiers: Vec<ComboModifier>,
        code: String,
        label: String,
    },
}

impl Default for HotkeySpec {
    fn default() -> Self {
        Self::Modifier {
            key: ModifierKey::RightOption,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModifierKey {
    RightOption,
    Fn,
    RightCommand,
    RightControl,
    LeftOption,
    LeftControl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ComboModifier {
    Command,
    Option,
    Control,
    Shift,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineKind {
    #[default]
    Local,
    Cloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LocalModelId {
    #[default]
    ParakeetTdtV3Int8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CloudProvider {
    #[default]
    Groq,
    OpenAi,
    Mistral,
    Custom,
}

impl CloudProvider {
    pub const fn default_base_url(self) -> &'static str {
        match self {
            Self::Groq => "https://api.groq.com/openai/v1",
            Self::OpenAi => "https://api.openai.com/v1",
            Self::Mistral => "https://api.mistral.ai/v1",
            Self::Custom => "",
        }
    }

    pub const fn default_model(self) -> &'static str {
        match self {
            Self::Groq => "whisper-large-v3-turbo",
            Self::OpenAi => "gpt-4o-mini-transcribe",
            Self::Mistral => "voxtral-mini-latest",
            Self::Custom => "whisper-1",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudProviderConfig {
    #[serde(default)]
    pub provider: CloudProvider,
    #[serde(default = "default_cloud_model")]
    pub model: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub language: Option<String>,
}

fn default_cloud_model() -> String {
    CloudProvider::default().default_model().to_owned()
}

impl Default for CloudProviderConfig {
    fn default() -> Self {
        let provider = CloudProvider::default();
        Self {
            provider,
            model: provider.default_model().to_owned(),
            base_url: String::new(),
            api_key: String::new(),
            language: None,
        }
    }
}

impl CloudProviderConfig {
    pub fn effective_base_url(&self) -> String {
        let trimmed = self.base_url.trim().trim_end_matches('/');
        if trimmed.is_empty() {
            self.provider.default_base_url().to_owned()
        } else {
            trimmed.to_owned()
        }
    }

    pub fn effective_model(&self) -> String {
        let trimmed = self.model.trim();
        if trimmed.is_empty() {
            self.provider.default_model().to_owned()
        } else {
            trimmed.to_owned()
        }
    }

    pub fn transcriptions_url(&self) -> Result<String, DictationError> {
        let base = self.effective_base_url();
        if base.is_empty() {
            return Err(DictationError::InvalidConfig(
                "Custom provider requires a base URL".to_owned(),
            ));
        }
        if base.ends_with("/audio/transcriptions") {
            Ok(base)
        } else {
            Ok(format!("{base}/audio/transcriptions"))
        }
    }

    pub fn public_view(&self) -> CloudProviderPublic {
        let trimmed = self.api_key.trim();
        CloudProviderPublic {
            provider: self.provider,
            model: self.model.clone(),
            base_url: self.base_url.clone(),
            has_api_key: !trimmed.is_empty(),
            api_key_hint: mask_api_key(trimmed),
            language: self.language.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudProviderPublic {
    pub provider: CloudProvider,
    pub model: String,
    pub base_url: String,
    pub has_api_key: bool,
    pub api_key_hint: Option<String>,
    pub language: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudProviderPatch {
    pub provider: CloudProvider,
    pub model: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    #[serde(default)]
    pub language: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub hotkey: HotkeySpec,
    #[serde(default)]
    pub engine: EngineKind,
    #[serde(default)]
    pub local_model: LocalModelId,
    #[serde(default = "default_idle_unload_secs")]
    pub idle_unload_secs: Option<u64>,
    #[serde(default)]
    pub cloud: CloudProviderConfig,
    #[serde(default = "default_true")]
    pub auto_paste: bool,
    #[serde(default = "default_true")]
    pub show_overlay: bool,
    #[serde(default)]
    pub input_device: Option<String>,
}

fn default_idle_unload_secs() -> Option<u64> {
    Some(120)
}

fn default_true() -> bool {
    true
}

impl Default for DictationConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            hotkey: HotkeySpec::default(),
            engine: EngineKind::default(),
            local_model: LocalModelId::default(),
            idle_unload_secs: default_idle_unload_secs(),
            cloud: CloudProviderConfig::default(),
            auto_paste: true,
            show_overlay: true,
            input_device: None,
        }
    }
}

impl DictationConfig {
    pub fn public_view(&self) -> DictationConfigPublic {
        DictationConfigPublic {
            enabled: self.enabled,
            hotkey: self.hotkey.clone(),
            engine: self.engine,
            local_model: self.local_model,
            idle_unload_secs: self.idle_unload_secs,
            cloud: self.cloud.public_view(),
            auto_paste: self.auto_paste,
            show_overlay: self.show_overlay,
            input_device: self.input_device.clone(),
        }
    }

    pub fn apply_patch(&mut self, patch: DictationConfigPatch) {
        self.enabled = patch.enabled;
        self.hotkey = patch.hotkey;
        self.engine = patch.engine;
        self.local_model = patch.local_model;
        self.idle_unload_secs = patch.idle_unload_secs;
        self.auto_paste = patch.auto_paste;
        self.show_overlay = patch.show_overlay;
        self.input_device = patch
            .input_device
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty());

        self.cloud.provider = patch.cloud.provider;
        self.cloud.model = patch.cloud.model.trim().to_owned();
        self.cloud.base_url = patch.cloud.base_url.trim().to_owned();
        self.cloud.language = patch
            .cloud
            .language
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty());

        if patch.cloud.clear_api_key {
            self.cloud.api_key.clear();
        } else if let Some(key) = patch.cloud.api_key {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                self.cloud.api_key = trimmed.to_owned();
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationConfigPublic {
    pub enabled: bool,
    pub hotkey: HotkeySpec,
    pub engine: EngineKind,
    pub local_model: LocalModelId,
    pub idle_unload_secs: Option<u64>,
    pub cloud: CloudProviderPublic,
    pub auto_paste: bool,
    pub show_overlay: bool,
    pub input_device: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationConfigPatch {
    pub enabled: bool,
    pub hotkey: HotkeySpec,
    pub engine: EngineKind,
    pub local_model: LocalModelId,
    pub idle_unload_secs: Option<u64>,
    pub cloud: CloudProviderPatch,
    pub auto_paste: bool,
    pub show_overlay: bool,
    pub input_device: Option<String>,
}

pub fn config_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(CONFIG_FILE_NAME)
}

pub fn load_config(config_dir: &Path) -> Result<DictationConfig, DictationError> {
    let path = config_file_path(config_dir);
    if !path.exists() {
        return Ok(DictationConfig::default());
    }
    let raw = fs::read_to_string(&path).map_err(|source| DictationError::Io {
        path: path.clone(),
        source,
    })?;
    toml::from_str(&raw).map_err(|error| DictationError::InvalidConfig(error.to_string()))
}

pub fn save_config(config_dir: &Path, config: &DictationConfig) -> Result<(), DictationError> {
    fs::create_dir_all(config_dir).map_err(|source| DictationError::Io {
        path: config_dir.to_path_buf(),
        source,
    })?;

    let path = config_file_path(config_dir);
    let tmp_path = config_dir.join(format!("{CONFIG_FILE_NAME}.tmp"));
    let body =
        toml::to_string_pretty(config).map_err(|e| DictationError::InvalidConfig(e.to_string()))?;

    write_private_file(&tmp_path, body.as_bytes())?;
    fs::rename(&tmp_path, &path).map_err(|source| DictationError::Io { path, source })?;
    Ok(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), DictationError> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|source| DictationError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    file.write_all(bytes).map_err(|source| DictationError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    file.sync_all().map_err(|source| DictationError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|source| {
            DictationError::Io {
                path: path.to_path_buf(),
                source,
            }
        })?;
    }
    Ok(())
}

pub fn mask_api_key(key: &str) -> Option<String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        let tail: String = chars[chars.len().saturating_sub(2)..].iter().collect();
        return Some(format!("•••{tail}"));
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    Some(format!("{head}•••{tail}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_loads_with_private_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = DictationConfig {
            enabled: true,
            engine: EngineKind::Cloud,
            cloud: CloudProviderConfig {
                provider: CloudProvider::OpenAi,
                api_key: "sk-test-secret-9876".to_owned(),
                language: Some("es".to_owned()),
                ..Default::default()
            },
            hotkey: HotkeySpec::Combo {
                modifiers: vec![ComboModifier::Option],
                code: "Space".to_owned(),
                label: "Option+Space".to_owned(),
            },
            ..Default::default()
        };

        save_config(dir.path(), &cfg).unwrap();
        let loaded = load_config(dir.path()).unwrap();
        assert_eq!(loaded, cfg);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(config_file_path(dir.path()))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn public_view_never_exposes_raw_key() {
        let mut cfg = DictationConfig::default();
        cfg.cloud.api_key = "gsk_supersecretkey1234".to_owned();
        let public = cfg.public_view();
        assert!(public.cloud.has_api_key);
        assert_eq!(public.cloud.api_key_hint.as_deref(), Some("gsk_•••1234"));
        let serialized = serde_json::to_string(&public).unwrap();
        assert!(!serialized.contains("supersecretkey"));
    }

    #[test]
    fn patch_preserves_existing_api_key_unless_replaced_or_cleared() {
        let mut cfg = DictationConfig::default();
        cfg.cloud.api_key = "existing-key-5678".to_owned();

        cfg.apply_patch(DictationConfigPatch {
            enabled: true,
            hotkey: HotkeySpec::default(),
            engine: EngineKind::Cloud,
            local_model: LocalModelId::ParakeetTdtV3Int8,
            idle_unload_secs: Some(300),
            cloud: CloudProviderPatch {
                provider: CloudProvider::Groq,
                model: "whisper-large-v3-turbo".to_owned(),
                base_url: String::new(),
                api_key: None,
                clear_api_key: false,
                language: None,
            },
            auto_paste: true,
            show_overlay: true,
            input_device: None,
        });
        assert_eq!(cfg.cloud.api_key, "existing-key-5678");

        cfg.apply_patch(DictationConfigPatch {
            enabled: true,
            hotkey: HotkeySpec::default(),
            engine: EngineKind::Cloud,
            local_model: LocalModelId::ParakeetTdtV3Int8,
            idle_unload_secs: None,
            cloud: CloudProviderPatch {
                provider: CloudProvider::Groq,
                model: "whisper-large-v3-turbo".to_owned(),
                base_url: String::new(),
                api_key: None,
                clear_api_key: true,
                language: None,
            },
            auto_paste: false,
            show_overlay: false,
            input_device: None,
        });
        assert!(cfg.cloud.api_key.is_empty());
        assert_eq!(cfg.idle_unload_secs, None);
    }
}
