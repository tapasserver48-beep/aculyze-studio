# Aculyze Studio — Android app (TWA)

This folder builds the Android **APK** for Aculyze Studio. It's a
**Trusted Web Activity (TWA)**: a thin native wrapper that opens the live
site `https://aculyze-studio.onrender.com` full-screen, with no browser
address bar, reusing the PWA (manifest, icons, service worker).

Because the app loads the hosted site, **it needs an internet connection**
and always shows the latest deployed version — you don't rebuild the APK
when the web app changes, only when you change the icon, name, or app
version.

## The installable file

Building produces (git-ignored, not committed):

```
android-twa/app-release-signed.apk   <- send this to a phone and tap to install
```

To install on a phone: copy the APK over, then in the file manager tap it
and allow "install from unknown sources" when prompted. (This is a
direct-install / sideload APK — not from the Play Store.)

## Full-screen (no URL bar)

The app only drops the browser address bar once the server proves it owns
the app via **Digital Asset Links**. That file is served by the Node app at:

```
GET /.well-known/assetlinks.json   (route in ../server.js)
```

It contains this app's package id `studio.aculyze.twa` and the SHA-256 of
the signing key. If you ever re-create the keystore, update the fingerprint
in both `twa-manifest.json` and `server.js`.

## Rebuilding

Requires JDK 17 and the Android SDK. Bubblewrap's config lives in
`~/.bubblewrap/config.json`.

```bash
# 1) assemble (unsigned)
JAVA_HOME=<jdk17> ANDROID_HOME=<sdk> ./gradlew.bat assembleRelease --no-daemon

# 2) align + sign with the keystore
<sdk>/build-tools/<ver>/zipalign.exe -f -p 4 \
  app/build/outputs/apk/release/app-release-unsigned.apk app-release-aligned.apk
<sdk>/build-tools/<ver>/apksigner.bat sign \
  --ks android.keystore --ks-key-alias aculyze \
  --out app-release-signed.apk app-release-aligned.apk
```

To change app version, name, colors or icons, edit `twa-manifest.json`,
run `bubblewrap update`, then rebuild.

## ⚠️ Keep the signing key safe

`android.keystore` and `.keystore-password.txt` are **git-ignored on
purpose** and are **not** in the repo. Back them up somewhere safe:

- Losing them means you can never ship an update that installs over the
  current app (Android rejects a different signature).
- Leaking them lets anyone sign an app as you.
