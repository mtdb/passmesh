package io.github.mtdb.passmesh.keys

import android.hardware.biometrics.BiometricManager
import android.os.Build
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.util.UUID
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BiometricUnlockStoreTest {
    @Test
    fun keyRequiresPerUseStrongBiometricAndCannotEncryptWithoutAuthentication() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assumeTrue(
            context
                .getSystemService(BiometricManager::class.java)
                .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
                BiometricManager.BIOMETRIC_SUCCESS
        )
        val id = UUID.randomUUID().toString()
        val alias = "passmesh.test.biometric.$id"
        val store = BiometricUnlockStore(context.noBackupFilesDir.resolve("bio-test-$id"), alias)
        try {
            val cipher = store.prepareSetup()
            val secretKey =
                KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey(alias, null)
                    as SecretKey
            val info =
                SecretKeyFactory.getInstance(secretKey.algorithm, "AndroidKeyStore")
                    .getKeySpec(secretKey, KeyInfo::class.java) as KeyInfo

            assertEquals(KeyProperties.AUTH_BIOMETRIC_STRONG, info.userAuthenticationType)
            assertEquals(0, info.userAuthenticationValidityDurationSeconds)
            assertTrue(info.isInvalidatedByBiometricEnrollment)
            if (Build.VERSION.SDK_INT >= 35) assertTrue(info.isUnlockedDeviceRequired)
            val error =
                assertThrows(GeneralSecurityException::class.java) {
                    cipher.doFinal(byteArrayOf(1, 2, 3))
                }
            assertTrue(
                generateSequence(error as Throwable?) { it.cause }
                    .any {
                        it is android.security.keystore.UserNotAuthenticatedException ||
                            it.message?.contains("Key user not authenticated") == true
                    }
            )
        } finally {
            store.delete()
        }
    }
}
