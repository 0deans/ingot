use super::error::{IdentityVaultError, IoErrorCategory, VaultOperation};

pub const VAULT_LOCKED_TOKEN: &str = "VAULT_LOCKED";
pub const VAULT_ACCESS_DENIED_TOKEN: &str = "VAULT_ACCESS_DENIED";
pub const VAULT_CORRUPT_TOKEN: &str = "VAULT_CORRUPT";
pub const VAULT_UNAVAILABLE_TOKEN: &str = "VAULT_UNAVAILABLE";

/// High-level Java exception family observed from `RemoteIdentityKeystore`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidKeystoreExceptionKind {
    Security,
    IllegalState,
    Io,
    Other,
}

/// Maps an Android Keystore exception class and safe error token into a typed,
/// secret-redacted [`IdentityVaultError`].
///
/// Only the leading `VAULT_*` token (if present) is inspected; raw exception
/// messages are never embedded in the returned error.
pub fn classify_android_keystore_error(
    operation: VaultOperation,
    exception_kind: AndroidKeystoreExceptionKind,
    message: Option<&str>,
) -> IdentityVaultError {
    if let Some(token) = message.and_then(extract_vault_error_token) {
        match token {
            VAULT_LOCKED_TOKEN | VAULT_ACCESS_DENIED_TOKEN => {
                return IdentityVaultError::Locked { operation };
            }
            VAULT_CORRUPT_TOKEN => {
                return IdentityVaultError::CorruptVaultData { operation };
            }
            VAULT_UNAVAILABLE_TOKEN => {
                return IdentityVaultError::Io {
                    operation,
                    category: IoErrorCategory::PlatformFailure,
                };
            }
            _ => {}
        }
    }

    match exception_kind {
        AndroidKeystoreExceptionKind::Security => IdentityVaultError::Locked { operation },
        AndroidKeystoreExceptionKind::IllegalState | AndroidKeystoreExceptionKind::Io => {
            IdentityVaultError::Io {
                operation,
                category: IoErrorCategory::PlatformFailure,
            }
        }
        AndroidKeystoreExceptionKind::Other => IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::Other,
        },
    }
}

fn extract_vault_error_token(message: &str) -> Option<&str> {
    let trimmed = message.trim_start();
    let token = trimmed
        .split(|ch: char| ch == ':' || ch.is_whitespace())
        .next()?;
    if token.starts_with("VAULT_") {
        Some(token)
    } else {
        None
    }
}

#[cfg(target_os = "android")]
mod jni_bridge {
    use std::borrow::Cow;

    use jni::objects::{JClass, JObject, JString, JThrowable, JValue};
    use jni::JNIEnv;
    use zeroize::Zeroizing;

    use super::{
        classify_android_keystore_error, AndroidKeystoreExceptionKind, IdentityVaultError,
        IoErrorCategory, VaultOperation,
    };

    const KEYSTORE_CLASS_DOT: &str = "me.odean.ingot.RemoteIdentityKeystore";
    const KEYSTORE_CLASS_SLASH: &str = "me/odean/ingot/RemoteIdentityKeystore";

    enum FrameError {
        Vault(IdentityVaultError),
        Jni,
    }

    impl From<jni::errors::Error> for FrameError {
        fn from(_err: jni::errors::Error) -> Self {
            Self::Jni
        }
    }

    pub(in super::super) fn read_secret(
        service: &str,
        entry: &str,
    ) -> Result<Option<String>, IdentityVaultError> {
        with_keystore_class(VaultOperation::Read, |env, context_obj, keystore_class| {
            let service_jstr = env
                .new_string(service)
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Read, err)))?;
            let entry_jstr = env
                .new_string(entry)
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Read, err)))?;

            let result = env
                    .call_static_method(
                        keystore_class,
                        "readSecret",
                        "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                        &[
                            JValue::Object(context_obj),
                            JValue::Object(&service_jstr),
                            JValue::Object(&entry_jstr),
                        ],
                    )
                    .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Read, err)))?;

            let obj = result
                .l()
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Read, err)))?;
            if obj.is_null() {
                return Ok(None);
            }

            let jstr = JString::from(obj);
            let java_str = env
                .get_string(&jstr)
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Read, err)))?;
            let decoded: Cow<'_, str> = (&java_str).into();
            Ok(Some(decoded.into_owned()))
        })
    }

    pub(in super::super) fn write_secret(
        service: &str,
        entry: &str,
        secret: &str,
    ) -> Result<(), IdentityVaultError> {
        with_keystore_class(VaultOperation::Write, |env, context_obj, keystore_class| {
            let service_jstr = env
                .new_string(service)
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Write, err)))?;
            let entry_jstr = env
                .new_string(entry)
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Write, err)))?;
            let secret_copy = Zeroizing::new(secret.to_owned());
            let secret_jstr = env
                .new_string(secret_copy.as_str())
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Write, err)))?;

            env.call_static_method(
                    keystore_class,
                    "writeSecret",
                    "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                    &[
                        JValue::Object(context_obj),
                        JValue::Object(&service_jstr),
                        JValue::Object(&entry_jstr),
                        JValue::Object(&secret_jstr),
                    ],
                )
                .map_err(|err| FrameError::Vault(map_jni_error(env, VaultOperation::Write, err)))?;

            Ok(())
        })
    }

    pub(in super::super) fn delete_secret(
        service: &str,
        entry: &str,
    ) -> Result<(), IdentityVaultError> {
        with_keystore_class(
            VaultOperation::Delete,
            |env, context_obj, keystore_class| {
                let service_jstr = env.new_string(service).map_err(|err| {
                    FrameError::Vault(map_jni_error(env, VaultOperation::Delete, err))
                })?;
                let entry_jstr = env.new_string(entry).map_err(|err| {
                    FrameError::Vault(map_jni_error(env, VaultOperation::Delete, err))
                })?;

                env.call_static_method(
                    keystore_class,
                    "deleteSecret",
                    "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)V",
                    &[
                        JValue::Object(context_obj),
                        JValue::Object(&service_jstr),
                        JValue::Object(&entry_jstr),
                    ],
                )
                .map_err(|err| {
                    FrameError::Vault(map_jni_error(env, VaultOperation::Delete, err))
                })?;

                Ok(())
            },
        )
    }

    fn with_keystore_class<T, F>(operation: VaultOperation, f: F) -> Result<T, IdentityVaultError>
    where
        F: FnOnce(&mut JNIEnv<'_>, &JObject<'_>, &JClass<'_>) -> Result<T, FrameError>,
    {
        let android_ctx = ndk_context::android_context();
        let vm_ptr = android_ctx.vm().cast::<jni::sys::JavaVM>();
        let ctx_ptr = android_ctx.context().cast::<jni::sys::_jobject>();
        if vm_ptr.is_null() || ctx_ptr.is_null() {
            return Err(IdentityVaultError::Io {
                operation,
                category: IoErrorCategory::PlatformFailure,
            });
        }

        // SAFETY: `ndk_context::android_context()` provides the process-wide `JavaVM` pointer
        // initialized by the Android host runtime prior to Rust execution, and null was checked above.
        let vm = unsafe { jni::JavaVM::from_raw(vm_ptr) }.map_err(|_| IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::PlatformFailure,
        })?;
        let mut env = vm
            .attach_current_thread()
            .map_err(|_| IdentityVaultError::Io {
                operation,
                category: IoErrorCategory::PlatformFailure,
            })?;

        env.with_local_frame(16, |env| {
            // SAFETY: `ctx_ptr` is the non-null Android `Context` jobject held by `ndk_context`
            // for the lifetime of the host activity/application; `JObject` does not implement
            // `Drop` and will not delete the underlying JNI reference.
            let context_obj = unsafe { JObject::from_raw(ctx_ptr) };
            let keystore_class = load_keystore_class(env, &context_obj)
                .map_err(|err| FrameError::Vault(map_jni_error(env, operation, err)))?;
            f(env, &context_obj, &keystore_class)
        })
        .map_err(|err| match err {
            FrameError::Vault(vault_err) => vault_err,
            FrameError::Jni => IdentityVaultError::Io {
                operation,
                category: IoErrorCategory::PlatformFailure,
            },
        })
    }

    fn load_keystore_class<'local>(
        env: &mut JNIEnv<'local>,
        context_obj: &JObject<'_>,
    ) -> jni::errors::Result<JClass<'local>> {
        // Resolve via the application Context ClassLoader so calls from native worker
        // threads (e.g. Tokio blocking pool) can still load app Kotlin classes.
        let loader_val = env.call_method(
            context_obj,
            "getClassLoader",
            "()Ljava/lang/ClassLoader;",
            &[],
        )?;
        let loader_obj = loader_val.l()?;
        if !loader_obj.is_null() {
            let class_name = env.new_string(KEYSTORE_CLASS_DOT)?;
            let class_val = env.call_method(
                &loader_obj,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&class_name)],
            )?;
            let class_obj = class_val.l()?;
            if !class_obj.is_null() {
                return Ok(JClass::from(class_obj));
            }
        }
        env.find_class(KEYSTORE_CLASS_SLASH)
    }

    fn map_jni_error(
        env: &mut JNIEnv<'_>,
        operation: VaultOperation,
        err: jni::errors::Error,
    ) -> IdentityVaultError {
        if !matches!(err, jni::errors::Error::JavaException) {
            if let Ok(true) = env.exception_check() {
                let _ = env.exception_clear();
            }
            return IdentityVaultError::Io {
                operation,
                category: IoErrorCategory::PlatformFailure,
            };
        }

        let throwable = match env.exception_occurred() {
            Ok(throwable) => throwable,
            Err(_) => {
                let _ = env.exception_clear();
                return IdentityVaultError::Io {
                    operation,
                    category: IoErrorCategory::PlatformFailure,
                };
            }
        };
        let _ = env.exception_clear();

        if throwable.is_null() {
            return IdentityVaultError::Io {
                operation,
                category: IoErrorCategory::PlatformFailure,
            };
        }

        let exception_kind = classify_throwable_kind(env, &throwable);
        let message = read_throwable_message(env, &throwable);
        classify_android_keystore_error(
            operation,
            exception_kind,
            message.as_ref().map(|msg| msg.as_str()),
        )
    }

    fn classify_throwable_kind(
        env: &mut JNIEnv<'_>,
        throwable: &JThrowable<'_>,
    ) -> AndroidKeystoreExceptionKind {
        let is_security = env
            .is_instance_of(throwable, "java/lang/SecurityException")
            .unwrap_or(false);
        clear_pending_exception(env);
        if is_security {
            return AndroidKeystoreExceptionKind::Security;
        }

        let is_illegal_state = env
            .is_instance_of(throwable, "java/lang/IllegalStateException")
            .unwrap_or(false);
        clear_pending_exception(env);
        if is_illegal_state {
            return AndroidKeystoreExceptionKind::IllegalState;
        }

        let is_io = env
            .is_instance_of(throwable, "java/io/IOException")
            .unwrap_or(false);
        clear_pending_exception(env);
        if is_io {
            return AndroidKeystoreExceptionKind::Io;
        }

        AndroidKeystoreExceptionKind::Other
    }

    fn read_throwable_message(
        env: &mut JNIEnv<'_>,
        throwable: &JThrowable<'_>,
    ) -> Option<Zeroizing<String>> {
        let msg_val = match env.call_method(throwable, "getMessage", "()Ljava/lang/String;", &[]) {
            Ok(val) => val,
            Err(_) => {
                clear_pending_exception(env);
                return None;
            }
        };
        let msg_obj = match msg_val.l() {
            Ok(obj) if !obj.is_null() => obj,
            _ => {
                clear_pending_exception(env);
                return None;
            }
        };
        let msg_jstr = JString::from(msg_obj);
        let java_str = match env.get_string(&msg_jstr) {
            Ok(s) => s,
            Err(_) => {
                clear_pending_exception(env);
                return None;
            }
        };
        let cow: Cow<'_, str> = (&java_str).into();
        Some(Zeroizing::new(cow.into_owned()))
    }

    fn clear_pending_exception(env: &JNIEnv<'_>) {
        if let Ok(true) = env.exception_check() {
            let _ = env.exception_clear();
        }
    }
}

#[cfg(target_os = "android")]
pub(super) use jni_bridge::{delete_secret, read_secret, write_secret};

#[cfg(test)]
mod tests {
    use super::{
        classify_android_keystore_error, AndroidKeystoreExceptionKind, VAULT_ACCESS_DENIED_TOKEN,
        VAULT_CORRUPT_TOKEN, VAULT_LOCKED_TOKEN, VAULT_UNAVAILABLE_TOKEN,
    };
    use crate::identity::error::{IdentityVaultError, IoErrorCategory, VaultOperation};

    #[test]
    fn error_tokens_map_to_expected_vault_errors_across_operations() {
        for operation in [
            VaultOperation::Read,
            VaultOperation::Write,
            VaultOperation::Delete,
        ] {
            assert_eq!(
                classify_android_keystore_error(
                    operation,
                    AndroidKeystoreExceptionKind::Security,
                    Some(&format!("{VAULT_LOCKED_TOKEN}: user auth required")),
                ),
                IdentityVaultError::Locked { operation }
            );
            assert_eq!(
                classify_android_keystore_error(
                    operation,
                    AndroidKeystoreExceptionKind::Security,
                    Some(&format!("  {VAULT_ACCESS_DENIED_TOKEN}: denied")),
                ),
                IdentityVaultError::Locked { operation }
            );
            assert_eq!(
                classify_android_keystore_error(
                    operation,
                    AndroidKeystoreExceptionKind::IllegalState,
                    Some(&format!("{VAULT_CORRUPT_TOKEN}: bad tag")),
                ),
                IdentityVaultError::CorruptVaultData { operation }
            );
            assert_eq!(
                classify_android_keystore_error(
                    operation,
                    AndroidKeystoreExceptionKind::Io,
                    Some(VAULT_UNAVAILABLE_TOKEN),
                ),
                IdentityVaultError::Io {
                    operation,
                    category: IoErrorCategory::PlatformFailure,
                }
            );
        }
    }

    #[test]
    fn exception_kind_fallbacks_and_redaction_hold() {
        assert_eq!(
            classify_android_keystore_error(
                VaultOperation::Read,
                AndroidKeystoreExceptionKind::Security,
                None,
            ),
            IdentityVaultError::Locked {
                operation: VaultOperation::Read,
            }
        );
        assert_eq!(
            classify_android_keystore_error(
                VaultOperation::Write,
                AndroidKeystoreExceptionKind::IllegalState,
                Some("unrecognized keystore state"),
            ),
            IdentityVaultError::Io {
                operation: VaultOperation::Write,
                category: IoErrorCategory::PlatformFailure,
            }
        );
        assert_eq!(
            classify_android_keystore_error(
                VaultOperation::Delete,
                AndroidKeystoreExceptionKind::Io,
                Some("unrecognized io"),
            ),
            IdentityVaultError::Io {
                operation: VaultOperation::Delete,
                category: IoErrorCategory::PlatformFailure,
            }
        );
        let other = classify_android_keystore_error(
            VaultOperation::Read,
            AndroidKeystoreExceptionKind::Other,
            Some("VAULT_CORRUPT_NOT_EXACT: secret-seed-should-never-appear"),
        );
        assert_eq!(
            other,
            IdentityVaultError::Io {
                operation: VaultOperation::Read,
                category: IoErrorCategory::Other,
            }
        );
        let rendered = format!("{other} {other:?}");
        assert!(!rendered.contains("secret-seed-should-never-appear"));
    }
}
