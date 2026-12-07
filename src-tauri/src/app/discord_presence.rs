use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};

use discord_presence::{event_handler::EventCallbackHandle, Client};
use ingot_minecraft::instance::ModLoaderType;
use ingot_minecraft::launcher::models::RunningInstanceSummary;
use ingot_settings::models::{DiscordAppearance, DiscordIcon, IntegrationSettings};
use tauri::{AppHandle, Runtime};

#[derive(PartialEq, Eq)]
struct Activity {
    image: Option<String>,
    title: Option<String>,
    version: Option<String>,
    started_at: Option<u64>,
}

struct PresenceSession {
    application_id: u64,
    client: Client,
    connection_generation: Arc<AtomicU64>,
    _ready_subscription: EventCallbackHandle,
    last_activity: Option<(u64, Activity)>,
}

impl PresenceSession {
    fn close(mut self) {
        if Client::is_ready() {
            if let Err(error) = self.client.clear_activity() {
                eprintln!("[Discord] Failed to clear activity: {error}");
            }
        }
        if let Err(error) = self.client.shutdown() {
            eprintln!("[Discord] Failed to shut down presence: {error}");
        }
    }
}

fn synchronize(
    mut session: Option<PresenceSession>,
    desired: Option<(u64, Activity)>,
) -> Option<PresenceSession> {
    let Some((application_id, activity)) = desired else {
        if let Some(session) = session {
            session.close();
        }
        return None;
    };
    if session
        .as_ref()
        .is_some_and(|current| current.application_id != application_id)
    {
        if let Some(previous) = session.take() {
            previous.close();
        }
    }
    let mut session = session.unwrap_or_else(|| {
        let mut client = Client::new(application_id);
        let connection_generation = Arc::new(AtomicU64::new(0));
        let ready_generation = connection_generation.clone();
        let ready_subscription = client.on_ready(move |_| {
            ready_generation.fetch_add(1, Ordering::Relaxed);
        });
        client.start();
        PresenceSession {
            application_id,
            client,
            connection_generation,
            _ready_subscription: ready_subscription,
            last_activity: None,
        }
    });
    let generation = session.connection_generation.load(Ordering::Relaxed);
    if !Client::is_ready() {
        session.last_activity = None;
    } else if !session
        .last_activity
        .as_ref()
        .is_some_and(|(previous_generation, previous)| {
            *previous_generation == generation && *previous == activity
        })
    {
        session.client.queue_activity(|mut payload| {
            if let Some(image) = &activity.image {
                payload = payload.assets(|assets| assets.large_image(image.clone()));
            }
            if let Some(title) = &activity.title {
                payload = payload.details(title.clone());
            }
            if let Some(version) = &activity.version {
                payload = payload.state(version.clone());
            }
            if let Some(started_at) = activity.started_at {
                payload = payload.timestamps(|timestamps| timestamps.start(started_at));
            }
            payload
        });
        session.last_activity = Some((generation, activity));
    }
    Some(session)
}

fn application_id(settings: &IntegrationSettings) -> Option<u64> {
    if !settings.discord_presence {
        return None;
    }
    configured_application_id()
}

pub(crate) fn configured_application_id() -> Option<u64> {
    option_env!("INGOT_DISCORD_APPLICATION_ID")
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|id| *id != 0)
}

fn latest_game(games: &[RunningInstanceSummary]) -> Option<&RunningInstanceSummary> {
    games.iter().max_by_key(|game| (game.started_at, game.pid))
}

pub(crate) fn start<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        let mut session = None;
        let mut interval = tokio::time::interval(Duration::from_secs(2));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let state = super::state(&app);
            let quitting = state.lifecycle.is_quitting();
            let games = state.games.get_running_instances().await;
            let app_handle = app.clone();
            let result = tokio::task::spawn_blocking(move || {
                let desired = if quitting {
                    None
                } else {
                    activity_snapshot(&app_handle, &games)
                };
                synchronize(session, desired)
            })
            .await;
            match result {
                Ok(next) => session = next,
                Err(error) => {
                    eprintln!("[Discord] Presence worker failed: {error}");
                    break;
                }
            }
            if quitting {
                break;
            }
        }
    });
}

fn loader_artwork(loader: &ModLoaderType) -> Option<&'static str> {
    match loader {
        ModLoaderType::Fabric => Some("https://avatars.githubusercontent.com/u/21025855"),
        ModLoaderType::Quilt => Some("https://avatars.githubusercontent.com/u/78571508"),
        ModLoaderType::NeoForge => Some("https://avatars.githubusercontent.com/u/138629134"),
        ModLoaderType::Forge => Some("https://avatars.githubusercontent.com/u/1390178"),
        ModLoaderType::Vanilla | ModLoaderType::Horizon => None,
    }
}

fn instance_artwork<'a>(icon: Option<&'a str>, loader: &ModLoaderType) -> Option<&'a str> {
    let icon = icon.unwrap_or_default().trim();
    if icon.is_empty() {
        return loader_artwork(loader);
    }
    if let Some(preset) = icon
        .strip_prefix("preset:")
        .or_else(|| icon.strip_prefix("loader:"))
    {
        let loader = serde_json::from_value::<ModLoaderType>(serde_json::Value::String(
            preset.trim().to_ascii_lowercase(),
        ))
        .ok()?;
        return loader_artwork(&loader);
    }
    Some(icon)
}

fn activity_image(
    appearance: &DiscordAppearance,
    instance_icon: Option<&str>,
    loader: &ModLoaderType,
) -> Option<String> {
    let source = match appearance.icon {
        DiscordIcon::Ingot => return None,
        DiscordIcon::Instance => instance_artwork(instance_icon, loader)?,
        DiscordIcon::Custom => appearance.custom_icon_url.as_deref()?,
    };
    // Only publish shareable artwork. Local icons and private links use the application icon.
    let Ok(url) = reqwest::Url::parse(source) else {
        return None;
    };
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.as_str().len() > 256
    {
        return None;
    }
    Some(url.into())
}

fn activity_snapshot<R: Runtime>(
    app: &AppHandle<R>,
    games: &[RunningInstanceSummary],
) -> Option<(u64, Activity)> {
    let game = latest_game(games)?;
    let state = super::state(app);
    let settings = match state.settings.load() {
        Ok(settings) => settings,
        Err(error) => {
            eprintln!("[Discord] Could not load presence settings: {error}");
            return None;
        }
    };
    let id = application_id(&settings.integrations)?;
    let instances = match state.instances.load() {
        Ok(instances) => instances,
        Err(error) => {
            eprintln!("[Discord] Could not load instance metadata: {error}");
            return None;
        }
    };
    let instance = instances
        .into_iter()
        .find(|instance| instance.id == game.instance_id)?;
    // Discord limits presence text fields. Bound the text without splitting UTF-8.
    let appearance = settings.integrations.discord_appearance;
    let title = (!appearance.hide_instance_name).then(|| instance.name.chars().take(64).collect());
    let version = (!appearance.hide_game_version).then(|| {
        format!("Minecraft {}", instance.game_version)
            .chars()
            .take(64)
            .collect()
    });
    Some((
        id,
        Activity {
            image: activity_image(&appearance, instance.icon.as_deref(), &instance.loader),
            title,
            version,
            started_at: (!appearance.hide_elapsed_time).then_some(game.started_at),
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artwork_follows_the_selected_source_and_falls_back_for_local_icons() {
        let mut appearance = DiscordAppearance::default();
        let icon = Some("https://example.org/pack.png");
        assert_eq!(
            activity_image(&appearance, icon, &ModLoaderType::Fabric),
            None
        );
        appearance.icon = DiscordIcon::Instance;
        assert_eq!(
            activity_image(&appearance, icon, &ModLoaderType::Fabric).as_deref(),
            icon
        );
        for icon in [None, Some("preset:fabric"), Some("loader:fabric")] {
            assert_eq!(
                activity_image(&appearance, icon, &ModLoaderType::Fabric).as_deref(),
                Some("https://avatars.githubusercontent.com/u/21025855")
            );
        }
        for local in ["data:image/png;base64,AA", "https://example.org/a?token=x"] {
            assert_eq!(
                activity_image(&appearance, Some(local), &ModLoaderType::Fabric),
                None
            );
        }
        appearance.icon = DiscordIcon::Custom;
        appearance.custom_icon_url = Some("https://example.org/custom.png".into());
        assert_eq!(
            activity_image(&appearance, icon, &ModLoaderType::Fabric),
            appearance.custom_icon_url
        );
    }

    #[test]
    fn opted_out_settings_do_not_publish_and_latest_session_wins() {
        let settings = IntegrationSettings::default();
        assert_eq!(application_id(&settings), None);
        let games = [
            RunningInstanceSummary {
                instance_id: "first".into(),
                pid: 2,
                started_at: 100,
            },
            RunningInstanceSummary {
                instance_id: "latest".into(),
                pid: 1,
                started_at: 200,
            },
        ];
        assert_eq!(
            latest_game(&games).map(|game| game.instance_id.as_str()),
            Some("latest")
        );
        assert!(latest_game(&[]).is_none());
    }
}
