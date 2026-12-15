package com.mandonothing.ops

import androidx.credentials.exceptions.CreateCredentialCustomException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.ConstraintError
import androidx.credentials.exceptions.domerrors.NotAllowedError
import androidx.credentials.exceptions.domerrors.SecurityError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class FieldAuthTest {
    @Test
    fun onlyProductionOriginOnDebugBuildPrefersBrowser() {
        val production = "https://protocolx.mandonothing.com"
        val configured = "https://${BuildConfig.PASSKEY_HOST}"
        assertEquals(configured == production, FieldPasskey.preferBrowser(production, debug = true))
        assertFalse(FieldPasskey.preferBrowser(production, debug = false))
        assertFalse(FieldPasskey.preferBrowser("https://staging.example", debug = true))
        assertFalse(FieldPasskey.preferBrowser("$production.other.example", debug = true))
        assertFalse(FieldPasskey.preferBrowser("$production:9443", debug = true))
        assertFalse(FieldPasskey.preferBrowser("http://protocolx.mandonothing.com", debug = true))
    }

    @Test
    fun browserLaunchRequiresTheConfiguredCallbackServer() {
        val trusted = "https://${BuildConfig.PASSKEY_HOST}"
        val other = "https://other.example"
        assertTrue(FieldPasskey.canLaunchBrowser(trusted, "  $trusted/  "))
        assertFalse(FieldPasskey.canLaunchBrowser(trusted, other))
        assertFalse(FieldPasskey.canLaunchBrowser(trusted, "$trusted:9443"))
        assertFalse(FieldPasskey.canLaunchBrowser(trusted, "invalid address"))
        assertFalse(FieldPasskey.canLaunchBrowser(other, other))
    }

    @Test
    fun webPasskeyRequiresTheOriginalServerVerifierAndBoundedAge() {
        val trusted = "https://${BuildConfig.PASSKEY_HOST}"
        assertTrue(FieldPasskey.canUseBrowser(trusted))
        assertFalse(FieldPasskey.canUseBrowser("$trusted.other.example"))
        assertFalse(FieldPasskey.canUseBrowser("http://${BuildConfig.PASSKEY_HOST}"))
        val verifier = "v".repeat(43)
        val state = FieldPasskey.handoffState(verifier)
        val code = "x".repeat(43)
        assertEquals(FieldPasskey.Callback.VALID, FieldPasskey.checkCallback(code, state, verifier, 0))
        assertEquals(FieldPasskey.Callback.VALID, FieldPasskey.checkCallback(code, state, verifier, 300_000))
        assertEquals(FieldPasskey.Callback.EXPIRED, FieldPasskey.checkCallback(code, state, verifier, 300_001))
        assertEquals(FieldPasskey.Callback.INVALID, FieldPasskey.checkCallback(code, state, verifier, -1))
        assertEquals(FieldPasskey.Callback.INVALID, FieldPasskey.checkCallback(code + "?", state, verifier, 1))
        assertEquals(FieldPasskey.Callback.INVALID, FieldPasskey.checkCallback(code, null, verifier, 1))
        val newer = "w".repeat(43)
        for (age in listOf(1L, 300_001L)) {
            assertEquals(FieldPasskey.Callback.INVALID, FieldPasskey.checkCallback(code, state, newer, age))
        }
        assertEquals(FieldPasskey.Callback.INVALID, FieldPasskey.checkCallback(code, state, "", 300_001))
    }

    @Test
    fun configuredServerPrefersSavedPreferenceAndFallsBackToDefault() {
        assertEquals("https://default.example", resolveConfiguredServer(null, "https://default.example"))
        assertEquals("https://default.example", resolveConfiguredServer("   ", "https://default.example"))
        assertEquals(
            "https://staging.example:9443",
            resolveConfiguredServer("  https://staging.example:9443  ", "https://default.example"),
        )
    }

    @Test
    fun emailActivationClientUsesConfiguredServerAndDoesNotFallBackOnInvalidCustomServer() {
        val staging = emailActivationClient("https://staging.example:9443/", "https://prod.example", allowLocalHttp = false)
        assertEquals("https://staging.example:9443", staging.origin)

        val fallback = emailActivationClient(null, "https://prod.example", allowLocalHttp = false)
        assertEquals("https://prod.example", fallback.origin)

        assertThrows(IllegalArgumentException::class.java) {
            emailActivationClient("http://staging.example", "https://prod.example", allowLocalHttp = false)
        }
    }

    @Test
    fun extractActivationTokenSupportsFragmentAndIntentExtra() {
        val valid = "a".repeat(43)
        val other = "b".repeat(43)
        assertEquals(valid, extractActivationToken(valid, other))
        assertEquals(valid, extractActivationToken(null, valid))
        assertEquals(valid, extractActivationToken("short", valid))
        assertEquals(null, extractActivationToken("too-short", "bad!char" + "a".repeat(35)))
    }

    @Test
    fun unauthorizedMessagePrefersServerDetailAndUsesAccuratePasskeyFallback() {
        assertEquals(
            "请使用 Passkey 重新登录",
            unauthorizedMessage(OpsException(401, "请使用 Passkey 重新登录"), emailEnrollment = false),
        )
        assertEquals(
            "登录已失效，请使用 Passkey 重新登录",
            unauthorizedMessage(OpsException(401, "请求失败（HTTP 401）"), emailEnrollment = true),
        )
        assertEquals(
            "绑定已失效，请重新绑定",
            unauthorizedMessage(OpsException(401, "请求失败（HTTP 401）"), emailEnrollment = false),
        )
    }

    @Test
    fun passkeyCredentialErrorsProduceLocalDiagnosticMessagesInsteadOfNetworkFallback() {
        val providerMsg = formatErrorMessage(CreateCredentialProviderConfigurationException("missing"))
        assertTrue(providerMsg.contains("Passkey"))
        assertFalse(providerMsg.contains("服务地址和网络"))

        val getProviderMsg = formatErrorMessage(GetCredentialProviderConfigurationException("outdated gms"))
        assertTrue(getProviderMsg.contains("Passkey"))
        assertFalse(getProviderMsg.contains("服务地址和网络"))

        val lockMsg = formatErrorMessage(CreateCredentialUnknownException("User must set a lock screen"))
        assertTrue(lockMsg.contains("锁屏"))
        assertFalse(lockMsg.contains("服务地址和网络"))

        val assetLinksMsg = formatErrorMessage(CreateCredentialUnknownException("Caller signature cannot be verified via assetlinks"))
        assertTrue(assetLinksMsg.contains("签名"))
        assertFalse(assetLinksMsg.contains("服务地址和网络"))

        val domSecurityMsg = formatErrorMessage(CreatePublicKeyCredentialDomException(SecurityError(), "bad rp"))
        assertTrue(domSecurityMsg.contains("签名"))

        val domConstraintMsg = formatErrorMessage(GetPublicKeyCredentialDomException(ConstraintError(), "uv"))
        assertTrue(domConstraintMsg.contains("锁屏"))

        val notAllowedMsg = formatErrorMessage(GetPublicKeyCredentialDomException(NotAllowedError(), null))
        assertTrue(notAllowedMsg.contains("Passkey"))

        val unknownGetMsg = formatErrorMessage(GetCredentialUnknownException())
        assertTrue(unknownGetMsg.contains("Passkey"))
        assertFalse(unknownGetMsg.contains("服务地址和网络"))

        val customMsg = formatErrorMessage(CreateCredentialCustomException("custom.type", "play services unavailable"))
        assertTrue(customMsg.contains("Google Play"))

        val noCredMsg = formatErrorMessage(NoCredentialException())
        assertTrue(noCredMsg.contains("找不到"))
    }
}
