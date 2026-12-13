package me.odean.ingot

import android.content.Context
import androidx.annotation.Keep
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Keep
object RemoteIdentityKeystore {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val KEY_ALIAS = "me.odean.ingot.remote.identity.v1"
  private const val CIPHER_TRANSFORMATION = "AES/GCM/NoPadding"
  private const val VAULT_DIR_NAME = "ingot-remote-keystore"
  private const val BLOB_VERSION: Byte = 0x01
  private const val GCM_IV_LEN = 12
  private const val GCM_TAG_LEN_BYTES = 16
  private const val GCM_TAG_LEN_BITS = GCM_TAG_LEN_BYTES * 8
  private const val MIN_BLOB_LEN = 1 + GCM_IV_LEN + GCM_TAG_LEN_BYTES

  private val vaultLock = Any()

  @JvmStatic
  @Keep
  fun readSecret(context: Context, service: String, entry: String): String? {
    synchronized(vaultLock) {
      val entryFile = resolveEntryFile(context, service, entry)
      if (!entryFile.exists()) {
        return null
      }
      if (!entryFile.isFile) {
        throw IllegalStateException("VAULT_CORRUPT: vault entry path is not a regular file")
      }

      val blob = try {
        entryFile.readBytes()
      } catch (err: SecurityException) {
        throw SecurityException("VAULT_ACCESS_DENIED: permission denied reading vault entry", err)
      } catch (err: IOException) {
        throw IOException("VAULT_UNAVAILABLE: failed to read vault entry", err)
      }

      if (blob.size < MIN_BLOB_LEN || blob[0] != BLOB_VERSION) {
        throw IllegalStateException("VAULT_CORRUPT: invalid vault entry header or length")
      }

      val secretKey = getOrCreateKey(createIfMissing = false)
        ?: throw IllegalStateException("VAULT_CORRUPT: keystore key missing for existing vault entry")

      val iv = blob.copyOfRange(1, 1 + GCM_IV_LEN)
      val ciphertext = blob.copyOfRange(1 + GCM_IV_LEN, blob.size)
      var plaintext: ByteArray? = null
      try {
        val cipher = Cipher.getInstance(CIPHER_TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_LEN_BITS, iv))
        plaintext = cipher.doFinal(ciphertext)
        return String(plaintext, Charsets.UTF_8)
      } catch (err: AEADBadTagException) {
        throw IllegalStateException("VAULT_CORRUPT: vault entry authentication tag mismatch", err)
      } catch (err: UserNotAuthenticatedException) {
        throw SecurityException("VAULT_LOCKED: keystore key requires authentication", err)
      } catch (err: KeyPermanentlyInvalidatedException) {
        throw IllegalStateException("VAULT_CORRUPT: keystore key permanently invalidated", err)
      } catch (err: SecurityException) {
        throw SecurityException("VAULT_ACCESS_DENIED: keystore access denied", err)
      } catch (err: Exception) {
        throw mapKeystoreFailure("failed to decrypt vault entry", err)
      } finally {
        plaintext?.fill(0)
        ciphertext.fill(0)
        iv.fill(0)
        blob.fill(0)
      }
    }
  }

  @JvmStatic
  @Keep
  fun writeSecret(context: Context, service: String, entry: String, secret: String) {
    synchronized(vaultLock) {
      val entryFile = resolveEntryFile(context, service, entry)
      val parentDir = entryFile.parentFile
        ?: throw IOException("VAULT_UNAVAILABLE: vault directory is unavailable")
      ensureVaultDirectory(parentDir)

      val secretKey = getOrCreateKey(createIfMissing = true)
        ?: throw IllegalStateException("VAULT_UNAVAILABLE: keystore key unavailable")

      val plaintext = secret.toByteArray(Charsets.UTF_8)
      var blob: ByteArray? = null
      var tempFile: File? = null
      try {
        val cipher = Cipher.getInstance(CIPHER_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey)
        val iv = cipher.iv
        if (iv == null || iv.size != GCM_IV_LEN) {
          throw IllegalStateException("VAULT_UNAVAILABLE: unexpected GCM IV length")
        }
        val ciphertext = cipher.doFinal(plaintext)
        val assembled = ByteArray(1 + GCM_IV_LEN + ciphertext.size)
        assembled[0] = BLOB_VERSION
        System.arraycopy(iv, 0, assembled, 1, GCM_IV_LEN)
        System.arraycopy(ciphertext, 0, assembled, 1 + GCM_IV_LEN, ciphertext.size)
        blob = assembled

        tempFile = File.createTempFile("entry-", ".tmp", parentDir)
        FileOutputStream(tempFile).use { output ->
          output.write(assembled)
          output.flush()
          output.fd.sync()
        }
        if (!tempFile.renameTo(entryFile)) {
          throw IOException("VAULT_UNAVAILABLE: failed to commit vault entry")
        }
        tempFile = null
      } catch (err: UserNotAuthenticatedException) {
        throw SecurityException("VAULT_LOCKED: keystore key requires authentication", err)
      } catch (err: KeyPermanentlyInvalidatedException) {
        throw IllegalStateException("VAULT_CORRUPT: keystore key permanently invalidated", err)
      } catch (err: SecurityException) {
        throw SecurityException("VAULT_ACCESS_DENIED: keystore access denied", err)
      } catch (err: IOException) {
        if (err.message?.startsWith("VAULT_") == true) {
          throw err
        }
        throw IOException("VAULT_UNAVAILABLE: failed to write vault entry", err)
      } catch (err: IllegalStateException) {
        if (err.message?.startsWith("VAULT_") == true) {
          throw err
        }
        throw IllegalStateException("VAULT_UNAVAILABLE: failed to encrypt vault entry", err)
      } catch (err: Exception) {
        throw mapKeystoreFailure("failed to write vault entry", err)
      } finally {
        plaintext.fill(0)
        blob?.fill(0)
        if (tempFile != null && tempFile.exists()) {
          tempFile.delete()
        }
      }
    }
  }

  @JvmStatic
  @Keep
  fun deleteSecret(context: Context, service: String, entry: String) {
    synchronized(vaultLock) {
      val entryFile = resolveEntryFile(context, service, entry)
      if (!entryFile.exists()) {
        return
      }
      if (!entryFile.isFile) {
        throw IllegalStateException("VAULT_CORRUPT: vault entry path is not a regular file")
      }
      val deleted = try {
        entryFile.delete()
      } catch (err: SecurityException) {
        throw SecurityException("VAULT_ACCESS_DENIED: permission denied deleting vault entry", err)
      }
      if (!deleted && entryFile.exists()) {
        throw IOException("VAULT_UNAVAILABLE: failed to delete vault entry")
      }
    }
  }

  private fun resolveEntryFile(context: Context, service: String, entry: String): File {
    if (service.isEmpty() || entry.isEmpty() || service.contains('\u0000') || entry.contains('\u0000')) {
      throw IllegalStateException("VAULT_UNAVAILABLE: invalid vault target")
    }
    val baseDir = context.noBackupFilesDir
      ?: throw IOException("VAULT_UNAVAILABLE: noBackupFilesDir is unavailable")
    val vaultDir = File(baseDir, VAULT_DIR_NAME)
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(service.toByteArray(Charsets.UTF_8))
    digest.update(0)
    digest.update(entry.toByteArray(Charsets.UTF_8))
    val hashBytes = digest.digest()
    val hexName = buildString(hashBytes.size * 2 + 4) {
      for (byte in hashBytes) {
        val value = byte.toInt() and 0xff
        append(Character.forDigit(value ushr 4, 16))
        append(Character.forDigit(value and 0x0f, 16))
      }
      append(".bin")
    }
    return File(vaultDir, hexName)
  }

  private fun ensureVaultDirectory(dir: File) {
    if (dir.isDirectory) {
      return
    }
    if (dir.exists()) {
      throw IllegalStateException("VAULT_CORRUPT: vault directory path is not a directory")
    }
    if (!dir.mkdirs() && !dir.isDirectory) {
      throw IOException("VAULT_UNAVAILABLE: failed to create vault directory")
    }
  }

  private fun getOrCreateKey(createIfMissing: Boolean): SecretKey? {
    try {
      val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER)
      keyStore.load(null)
      if (keyStore.containsAlias(KEY_ALIAS)) {
        val existing = keyStore.getKey(KEY_ALIAS, null)
          ?: throw IllegalStateException("VAULT_CORRUPT: keystore alias exists with null key")
        return existing as? SecretKey
          ?: throw IllegalStateException("VAULT_CORRUPT: keystore entry is not an AES secret key")
      }
      if (!createIfMissing) {
        return null
      }

      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
      val specBuilder = KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setRandomizedEncryptionRequired(true)
        .setUserAuthenticationRequired(false)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        specBuilder.setUnlockedDeviceRequired(false)
      }
      generator.init(specBuilder.build())
      return generator.generateKey()
    } catch (err: UserNotAuthenticatedException) {
      throw SecurityException("VAULT_LOCKED: keystore key requires authentication", err)
    } catch (err: KeyPermanentlyInvalidatedException) {
      throw IllegalStateException("VAULT_CORRUPT: keystore key permanently invalidated", err)
    } catch (err: SecurityException) {
      if (err.message?.startsWith("VAULT_") == true) {
        throw err
      }
      throw SecurityException("VAULT_ACCESS_DENIED: keystore access denied", err)
    } catch (err: IllegalStateException) {
      if (err.message?.startsWith("VAULT_") == true) {
        throw err
      }
      throw IllegalStateException("VAULT_UNAVAILABLE: android keystore unavailable", err)
    } catch (err: Exception) {
      throw mapKeystoreFailure("android keystore unavailable", err)
    }
  }

  private fun mapKeystoreFailure(summary: String, err: Throwable): RuntimeException {
    if (err is SecurityException) {
      if (err.message?.startsWith("VAULT_") == true) {
        return err
      }
      return SecurityException("VAULT_ACCESS_DENIED: $summary", err)
    }
    if (err is UserNotAuthenticatedException) {
      return SecurityException("VAULT_LOCKED: $summary", err)
    }
    if (err is KeyPermanentlyInvalidatedException || err is AEADBadTagException) {
      return IllegalStateException("VAULT_CORRUPT: $summary", err)
    }
    val detail = err.javaClass.simpleName
    if (detail.contains("KeyStoreException") || detail.contains("UnrecoverableKeyException")) {
      return IllegalStateException("VAULT_UNAVAILABLE: $summary", err)
    }
    return IllegalStateException("VAULT_UNAVAILABLE: $summary", err)
  }
}
