use crate::version::LibraryEntry;
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySubstitutions {
    #[serde(default)]
    pub libraries: HashMap<String, LibrarySubstitution>,
    #[serde(default)]
    pub artifact_mapping: HashMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum LibrarySubstitution {
    Skip(SkipEntry),
    Replace(Box<LibraryEntry>),
}

#[derive(Debug, Clone, Deserialize)]
pub struct SkipEntry {
    pub skip: bool,
}

#[derive(Debug, Clone)]
pub enum SubstitutionOutcome<'a> {
    Keep,
    Skip,
    Replace(&'a LibraryEntry),
}

impl LibrarySubstitutions {
    pub fn from_json(bytes: &[u8]) -> Result<Self, serde_json::Error> {
        serde_json::from_slice(bytes)
    }

    pub fn resolve<'a>(&'a self, lib: &LibraryEntry) -> SubstitutionOutcome<'a> {
        let mapped_name = self
            .artifact_mapping
            .get(&lib.name)
            .map(String::as_str)
            .unwrap_or(&lib.name);

        let Some(entry) = self.libraries.get(mapped_name) else {
            return SubstitutionOutcome::Keep;
        };

        match entry {
            LibrarySubstitution::Skip(skip) if skip.skip => SubstitutionOutcome::Skip,
            LibrarySubstitution::Skip(_) => SubstitutionOutcome::Keep,
            LibrarySubstitution::Replace(replacement) => SubstitutionOutcome::Replace(replacement),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::version::{DownloadArtifact, LibraryDownloads};

    fn sample_lib(name: &str) -> LibraryEntry {
        LibraryEntry {
            name: name.to_string(),
            downloads: Some(LibraryDownloads {
                artifact: Some(DownloadArtifact {
                    path: Some("sample.jar".to_string()),
                    sha1: None,
                    size: None,
                    url: "https://example.invalid/sample.jar".to_string(),
                }),
                classifiers: None,
            }),
            rules: None,
            natives: None,
            url: None,
        }
    }

    #[test]
    fn resolves_skip_replace_mapping_and_keep() {
        let raw = br#"{
            "artifactMapping": {
                "org.lwjgl:lwjgl:3.4.3-mojang": "org.lwjgl:lwjgl:3.4.3"
            },
            "libraries": {
                "org.lwjgl:lwjgl-glfw:3.3.3:natives-linux": { "skip": true },
                "org.lwjgl:lwjgl:3.4.3": {
                    "name": "org.lwjgl:lwjgl:3.4.3",
                    "downloads": {
                        "artifact": {
                            "path": "org/lwjgl/lwjgl/3.4.3/lwjgl-3.4.3.jar",
                            "url": "https://example.invalid/android-lwjgl.jar"
                        }
                    }
                }
            }
        }"#;
        let subs = LibrarySubstitutions::from_json(raw).unwrap();

        assert!(matches!(
            subs.resolve(&sample_lib("org.lwjgl:lwjgl-glfw:3.3.3:natives-linux")),
            SubstitutionOutcome::Skip
        ));
        assert!(matches!(
            subs.resolve(&sample_lib("com.google.guava:guava:32.0")),
            SubstitutionOutcome::Keep
        ));
        match subs.resolve(&sample_lib("org.lwjgl:lwjgl:3.4.3-mojang")) {
            SubstitutionOutcome::Replace(entry) => {
                assert_eq!(entry.name, "org.lwjgl:lwjgl:3.4.3");
                assert_eq!(
                    entry
                        .downloads
                        .as_ref()
                        .unwrap()
                        .artifact
                        .as_ref()
                        .unwrap()
                        .url,
                    "https://example.invalid/android-lwjgl.jar"
                );
            }
            _ => panic!("expected mapped replacement"),
        }
    }

    #[test]
    fn embedded_mojo_substitutions_parse_cleanly() {
        let bytes = include_bytes!("../../../../android/java-substitutions.json");
        let subs = LibrarySubstitutions::from_json(bytes).unwrap();
        assert!(!subs.libraries.is_empty());
        assert!(!subs.artifact_mapping.is_empty());
    }
}
