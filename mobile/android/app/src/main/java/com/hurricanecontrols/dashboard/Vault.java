package com.hurricanecontrols.dashboard;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Encrypts small secrets (the ntfy access token) with an AES-GCM key that lives in the Android Keystore. */
final class Vault {
    private static final String ALIAS = "hc_ntfy_token_key";
    private static final String PROVIDER = "AndroidKeyStore";

    private Vault() {}

    private static SecretKey key() throws GeneralSecurityException {
        try {
            KeyStore ks = KeyStore.getInstance(PROVIDER);
            ks.load(null);
            if (!ks.containsAlias(ALIAS)) {
                KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
                g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build());
                g.generateKey();
            }
            return (SecretKey) ks.getKey(ALIAS, null);
        } catch (java.io.IOException e) {
            throw new GeneralSecurityException(e);
        }
    }

    /** @return "iv:ciphertext", both Base64 */
    static String encrypt(String plain) throws GeneralSecurityException {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        byte[] ct = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    static String decrypt(String stored) throws GeneralSecurityException {
        int i = stored.indexOf(':');
        if (i < 0) throw new GeneralSecurityException("bad format");
        byte[] iv = Base64.decode(stored.substring(0, i), Base64.NO_WRAP);
        byte[] ct = Base64.decode(stored.substring(i + 1), Base64.NO_WRAP);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
        return new String(c.doFinal(ct), StandardCharsets.UTF_8);
    }
}
