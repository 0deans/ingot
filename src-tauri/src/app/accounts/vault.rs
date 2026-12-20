//! Native OS vault adapter; existing key names, chunking and service names are preserved.
//! On Android, `keyring` has no backend, so secrets are stored via the app's
//! AES-GCM Android Keystore vault (`RemoteIdentityKeystore`).
use ingot_accounts::account::credentials::{CredentialError, CredentialStore, VaultFailure};
#[cfg(not(target_os = "android"))]
use ingot_accounts::keyring_store;

pub(crate) struct OsCredentialStore;

#[cfg(not(target_os = "android"))]
fn failure(operation: &'static str, source: keyring_store::KeyringError) -> CredentialError {
    CredentialError::Vault {
        operation,
        source: VaultFailure::from(source),
    }
}

#[cfg(not(target_os = "android"))]
impl CredentialStore for OsCredentialStore {
    fn read(&self, id: &str) -> Result<Option<String>, CredentialError> {
        keyring_store::get_secret(id).map_err(|source| failure("read", source))
    }
    fn write(&self, id: &str, value: &str) -> Result<(), CredentialError> {
        keyring_store::save_secret(id, value).map_err(|source| failure("write", source))
    }
    fn delete(&self, id: &str) -> Result<(), CredentialError> {
        keyring_store::delete_secret(id).map_err(|source| failure("delete", source))
    }
}

#[cfg(target_os = "android")]
const ANDROID_ACCOUNTS_SERVICE: &str = "ingot-launcher";

#[cfg(target_os = "android")]
fn android_failure(
    operation: &'static str,
    source: ingot_remote::identity::error::IdentityVaultError,
) -> CredentialError {
    CredentialError::Vault {
        operation,
        source: VaultFailure::from_source(Box::new(source)),
    }
}

#[cfg(target_os = "android")]
impl CredentialStore for OsCredentialStore {
    fn read(&self, id: &str) -> Result<Option<String>, CredentialError> {
        use ingot_remote::identity::vault::{IdentitySecretStore, OsIdentitySecretStore};
        OsIdentitySecretStore
            .read(ANDROID_ACCOUNTS_SERVICE, id)
            .map_err(|source| android_failure("read", source))
    }

    fn write(&self, id: &str, value: &str) -> Result<(), CredentialError> {
        use ingot_remote::identity::vault::{IdentitySecretStore, OsIdentitySecretStore};
        OsIdentitySecretStore
            .write(ANDROID_ACCOUNTS_SERVICE, id, value)
            .map_err(|source| android_failure("write", source))
    }

    fn delete(&self, id: &str) -> Result<(), CredentialError> {
        use ingot_remote::identity::vault::{IdentitySecretStore, OsIdentitySecretStore};
        OsIdentitySecretStore
            .delete(ANDROID_ACCOUNTS_SERVICE, id)
            .map_err(|source| android_failure("delete", source))
    }
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;
    use std::error::Error;

    #[test]
    fn native_adapter_keeps_vault_operation_and_source_category() {
        let error = failure("delete", keyring_store::KeyringError::IncompleteCredentials);
        assert!(matches!(
            error,
            CredentialError::Vault {
                operation: "delete",
                ..
            }
        ));
        let vault = error
            .source()
            .unwrap()
            .downcast_ref::<VaultFailure>()
            .unwrap();
        assert!(matches!(
            vault
                .source()
                .unwrap()
                .downcast_ref::<keyring_store::KeyringError>(),
            Some(keyring_store::KeyringError::IncompleteCredentials)
        ));
    }
}
