# Zara Pex — Android app (TWA)

Builds the Android **APK** for Zara Pex. It's a **Trusted Web Activity**: a thin
native wrapper that opens the hosted app at `https://aculyze-studio.vercel.app`
full-screen (no browser bar), reusing the PWA manifest + icons.

It needs an internet connection and always serves the latest Vercel deploy, so
you only rebuild the APK to change the icon, name, or app version — not when the
web app changes.

## The installable file
Building produces (git-ignored, not committed):

```
zara-pex-apk/app-release-signed.apk   <- send to a phone and tap to install
```

## Full-screen (no URL bar)
Depends on `GET https://aculyze-studio.vercel.app/.well-known/assetlinks.json`
(served from `../zara-pex/public/.well-known/assetlinks.json`) carrying this
app's SHA-256 signing fingerprint. If you re-create the keystore, update the
fingerprint there and in `twa-manifest.json`.

## Rebuild
Requires JDK 17 + Android SDK (Bubblewrap config in `~/.bubblewrap/config.json`).

```bash
# regenerate the Android project from twa-manifest.json
bubblewrap update
# assemble + sign
./gradlew.bat assembleRelease --no-daemon
<sdk>/build-tools/<ver>/zipalign.exe -f -p 4 \
  app/build/outputs/apk/release/app-release-unsigned.apk app-release-aligned.apk
<sdk>/build-tools/<ver>/apksigner.bat sign \
  --ks android.keystore --ks-key-alias zarapex \
  --out app-release-signed.apk app-release-aligned.apk
```

## ⚠️ Keep the signing key safe
`android.keystore` + `.keystore-password.txt` are git-ignored and NOT in the
repo. Back them up: losing them means you can't ship an update that installs
over the current app; leaking them lets anyone sign as you.
