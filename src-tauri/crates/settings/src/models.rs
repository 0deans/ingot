use std::str::FromStr;

use serde::{Deserialize, Serialize};

use super::SettingsError;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LauncherBehavior {
    #[default]
    KeepOpen,
    HideToTray,
    Close,
}

impl LauncherBehavior {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::KeepOpen => "keepOpen",
            Self::HideToTray => "hideToTray",
            Self::Close => "close",
        }
    }
}

impl FromStr for LauncherBehavior {
    type Err = SettingsError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "keepOpen" => Ok(Self::KeepOpen),
            "hideToTray" => Ok(Self::HideToTray),
            "close" => Ok(Self::Close),
            _ => Err(SettingsError::InvalidBehavior(value.to_owned())),
        }
    }
}

impl TryFrom<&str> for LauncherBehavior {
    type Error = SettingsError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        value.parse()
    }
}

#[derive(Clone, Serialize, Deserialize, specta::Type, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemorySettings {
    pub min_ram_mb: u32,
    pub max_ram_mb: u32,
}

impl MemorySettings {
    /// Preserve the existing setter's normalization of reversed limits.
    pub fn normalized(min_mb: u32, max_mb: u32) -> Result<Self, SettingsError> {
        let settings = Self {
            min_ram_mb: min_mb.min(max_mb),
            max_ram_mb: min_mb.max(max_mb),
        };
        settings.validate()?;
        Ok(settings)
    }

    pub fn validate(&self) -> Result<(), SettingsError> {
        if self.min_ram_mb == 0 || self.min_ram_mb > self.max_ram_mb {
            return Err(SettingsError::InvalidMemory {
                min_mb: self.min_ram_mb,
                max_mb: self.max_ram_mb,
            });
        }
        Ok(())
    }
}

impl Default for MemorySettings {
    fn default() -> Self {
        Self {
            min_ram_mb: 2048,
            max_ram_mb: 4096,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, specta::Type, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowSettings {
    pub fullscreen: bool,
    pub width: u32,
    pub height: u32,
}

impl WindowSettings {
    pub fn validate(&self) -> Result<(), SettingsError> {
        if self.width == 0 || self.height == 0 {
            return Err(SettingsError::InvalidWindow {
                width: self.width,
                height: self.height,
            });
        }
        Ok(())
    }
}

impl Default for WindowSettings {
    fn default() -> Self {
        Self {
            fullscreen: false,
            width: 854,
            height: 480,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, specta::Type, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncSettings {
    pub sync_options: bool,
    pub sync_servers: bool,
    pub sync_resource_packs: bool,
    pub sync_command_history: bool,
    pub sync_creative_hotbars: bool,
    #[serde(default)]
    pub initialized_categories: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AssetWorkers {
    Four,
    #[default]
    Eight,
    Twelve,
}

impl AssetWorkers {
    pub fn count(self) -> usize {
        match self {
            Self::Four => 4,
            Self::Eight => 8,
            Self::Twelve => 12,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct IntegrationSettings {
    pub discord_presence: bool,
    pub discord_appearance: DiscordAppearance,
    pub asset_workers: AssetWorkers,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct DiscordAppearance {
    pub icon: DiscordIcon,
    pub custom_icon_url: Option<String>,
    pub hide_instance_name: bool,
    pub hide_game_version: bool,
    pub hide_elapsed_time: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum DiscordIcon {
    #[default]
    Ingot,
    Instance,
    Custom,
}

impl IntegrationSettings {
    fn is_default(&self) -> bool {
        self == &Self::default()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteConnectivityPreference {
    #[default]
    LanOnly,
    Internet,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteSettings {
    pub host_enabled: bool,
    pub connectivity_mode: RemoteConnectivityPreference,
    pub custom_relay_url: Option<String>,
}

impl RemoteSettings {
    fn is_default(&self) -> bool {
        self == &Self::default()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherSettings {
    pub memory: MemorySettings,
    #[serde(default)]
    pub launcher_behavior: LauncherBehavior,
    #[serde(default)]
    pub window: WindowSettings,
    #[serde(default)]
    pub sync: SyncSettings,
    #[serde(default, skip_serializing_if = "IntegrationSettings::is_default")]
    pub integrations: IntegrationSettings,
    #[serde(default, skip_serializing_if = "RemoteSettings::is_default")]
    pub remote: RemoteSettings,
}

impl LauncherSettings {
    pub fn validate(&self) -> Result<(), SettingsError> {
        self.memory.validate()?;
        self.window.validate()
    }
}
