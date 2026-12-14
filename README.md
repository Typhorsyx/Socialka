# Socialka

A small, room-code voice calling app built with Node.js, Express, WebSocket signaling, and a plain HTML/CSS/JavaScript client.

## Requirements

- Node.js 18 or newer
- npm (included with Node.js)

## Run locally

In PowerShell, from this project folder, run these commands:

```powershell
npm install
npm start
```

Open <http://localhost:3000> in two browser windows or on two devices on the same network, then enter the same room code. Allow microphone access when prompted. Microphone access requires HTTPS on deployed sites; localhost is allowed for local development.

The health check is available at <http://localhost:3000/health> and returns `ok`. The server uses `PORT` when provided by a host such as Render, and otherwise listens on port 3000.

## Deploy to Render

Create a **Web Service** from this repository. Set the build command to `npm install`, the start command to `npm start`, and the health check path to `/health`.

## Install on phone

- Android Chrome: open the site and choose **Install app**.
- iPhone Safari: open the site, tap **Share**, then **Add to Home Screen**.

## Audio modes

Choose **Voice** for noise and echo processing, or **High quality** for stereo music-friendly capture. High quality disables echo cancellation; use headphones. The selection is remembered on the device and can be changed during a call.

Audio settings let you choose a microphone and, where supported, a speaker; device choices are remembered and the microphone can be changed before or during a call. Device names may appear only after microphone permission, and speaker selection is unavailable in iOS Safari and Firefox, where the system sound settings control output.

Participants appear by display name, with a generated Guest name when no name is entered. A mint avatar ring indicates who is speaking, and your own row shows when your microphone is muted.

The signaling server and browser exchange heartbeats and reconnect with backoff while keeping a healthy peer audio connection alive. Use **Debug** during a call to inspect recent WebSocket, ICE and peer connection events; the panel keeps the latest 100 timestamped lines and can copy them to the clipboard.

During calls, Socialka requests a screen wake lock where the browser supports it and checks microphone health when the page returns to the foreground. **Audio settings** includes a playback buffer choice (Low latency, Balanced or Stable) on browsers that support receiver jitter-buffer targets. The Debug panel also reports inbound packet loss, jitter, buffering and concealment, plus outbound Opus settings and bitrate, to help diagnose audio dropouts.

## Interface and languages

The app is available in Ukrainian and English. The language is chosen automatically from the browser (English if it is neither), can be changed from the header (UA / EN) or in Settings, and is remembered on the device. All texts live in `public/i18n.js` (the English text is the key). To add a language, add a dictionary there and its code to `I18N_LANGUAGES` and the header select.

**Settings** (gear in the header, in the lobby and in a call): language, sound quality (Voice / High quality), microphone, speaker, playback buffer, room settings and participants (only in a call), and an Advanced section with connection details and the connection log. The call screen itself only has the room, invite, participants, music, and the Mute / Leave buttons.

## Music player (stages 8a/8b)

In a call, open **Music**. The room has one shared **queue**, visible to everybody and kept by the server in memory while the room is alive (only titles, never audio). Each participant adds tracks from **My files**: audio files (mp3, m4a, ogg, wav, flac, ...) stored on their own device in IndexedDB. A track plays from the device of the person who added it: the server asks that device to load and play it, and the sound travels on a dedicated second audio track of every peer connection (stereo Opus, 128 kbps), so it is never mixed into the microphone. When the queue moves to a track from another person, the music switches to their device automatically. Each listener has their own **Music volume** slider; the person whose device plays also has **Level for everyone**. Use headphones so the music does not leak into the microphone.

**Who controls playback** is a room setting that only the host changes (Music panel): *Only the host* or *Everyone*. Controllers can play, pause, skip, seek, reorder (up/down), remove any track and clear the queue. Everybody can always add their own tracks and remove their own tracks.

If a track's owner loses the connection, their tracks stay in the queue greyed out and return when they come back (same device, within the room's lifetime); if they leave or are removed, their tracks are removed. The queue is deleted when the room becomes empty. A track that cannot be played (file deleted, unsupported format) is marked unavailable and skipped. iPhone/Safari may need one tap before it can start music that was started remotely: any tap in the Music panel prepares it, otherwise a **Tap to start the music** button appears. Debug shows `music diagnostics` lines; the voice loss/jitter/buffer numbers exclude the music track.

## Computer sound as music (stage E3)

In the Windows app (Electron) the Music panel has **Add computer sound**: everything the PC plays (a browser, Ableton through a virtual cable, a game) goes to the room through the same music track, as a live queue entry owned by that person. It has no duration and no seeking; Play/Pause mutes or unmutes it, and removing the entry (or the capture ending) stops the sharing. Only one computer-sound entry per person. The call itself is excluded from the capture with `restrictOwnAudio`, which needs Electron 43.4 or newer (an older one warns in the Music panel, and other people would hear their own voices back). Windows only. In Chrome or Edge on a computer the same button asks for a tab: pick it and tick "Share tab audio".

## Moderation

The host's **Remove** button now also bans: the person cannot rejoin this room (by device id, and by IP unless someone else in the room shares it). The ban lives while the room exists; the host sees **Removed people** in room settings and can tap **Allow back**. Any non-host participant can **Report** someone from the participants list (once per person); the host gets a toast and a report counter next to the name, and decides. Chat spam: 6 messages per 10 s and no identical message within 10 s; 3 violations in a minute mute the chat for that person for 60 s. One person can have at most 30 tracks in the shared queue.

## Chat (stage 9)

In a call, tap the chat button in the bottom bar (next to Mute): the chat opens as a bottom sheet so the call stays visible above it, and while it is closed a badge counts new messages and a short banner shows the newest one. Write to everybody in the room. Messages are plain text (up to 500 characters, Enter sends, Shift+Enter adds a line), links are clickable, and the last 100 messages are kept by the server in memory while the room exists, so people who join or reconnect see the history. There is a short rate limit against spam.

## Android app

Android builds require Node.js 20 or newer and Android Studio with an Android SDK. From the project folder, run `npx cap sync android`, then run `cd android; .\gradlew assembleDebug` in PowerShell. The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Transfer the APK to the phone, allow installs from that source when Android prompts, then open the APK to install it. The app loads its web client from the configured Render server URL, so web-only updates arrive without rebuilding; native code or permission changes require building and installing a new APK. Render's free service may be asleep, so the first connection can be delayed while it cold-starts: the app shows its own "server is waking up" screen (native, in `MainActivity.java`; the web client removes it through `CallService.hideSplash`) instead of Render's loading page. The Windows app does the same with `electron/wake.html`: it polls `/health` and opens the client once the server answers `ok`.

## Google sign-in in the Windows app (stage G3)

Google does not allow sign-in inside embedded windows such as Electron, so the Windows app uses the system browser. **Continue with Google** opens `/desktop-login.html` in the default browser. After signing in there, the server issues a short-lived Firebase custom token for the signed-in user (`POST /api/account/desktop-token`, needs a verified email and a valid ID token). The page posts the token to a temporary server that the app runs on `127.0.0.1` (random port, a random `state` secret, Origin and Host checks, closed after the first valid answer or after 5 minutes), and the app signs in with `signInWithCustomToken`. The token is never stored on the server. Closing the sign-in window in the app cancels the wait. The code is in `electron/google-login.js`; builds of the `.exe` made before G3 do not show the button. Rebuild with `npm run dist` after updating.

## Profile photo (avatar)

A signed-in user can set a profile photo: open **Account**, then **Choose photo** and pick a picture from the computer or phone. The app crops the middle square, shrinks it to 192x192 and compresses it to JPEG (usually 8-30 KB) before uploading, so the picture never leaves the device in its original size. The server accepts only a real JPEG up to 40 KB and at most 256x256 (`PUT /api/account/avatar`, needs a verified email, 8 changes per minute), stores the bytes in the user's Firestore document (`users/{uid}`, fields `avatar` and `avatarAt`) and serves them at `GET /api/account/avatar/:uid?v=<avatarAt>` with a one-year cache (the version in the address changes with every new photo). The address is public because `<img>` cannot send a token; the uid is long and is shown only to friends and to people who find the user by nickname, and reads are limited per IP. Friends see the photo in the Friends list, in search results and in room invitations, and online friends get the change immediately. **Remove photo** deletes it. Without a photo the first letter of the nickname is shown, as before.

## Background behavior

In the PWA, Socialka uses Media Session controls for mute/unmute and hangup, and starts a separate silent keep-alive audio element from the Join action. The app logs page visibility and local microphone state and retries audio recovery when it returns to the foreground. Background calling remains subject to browser and operating-system limits: iOS suspends the microphone when the app is backgrounded or the screen locks, and Android PWA playback does not guarantee that the app stays active. The Capacitor Android app adds a microphone foreground service; the web PWA still has no native foreground service.

## Notes

- Create a room to get a short shareable code and optional invite link, or join an existing room by code. Rooms support two to eight participants (new rooms default to six); the creator is host and can edit the room name, limit, default audio mode, password and lock state, or remove participants. If the host leaves, the role passes to the longest-present remaining participant. Room settings and salted password hashes live in server memory and are removed when the room becomes empty.
- Rooms support up to eight participants with a full-mesh audio connection (upload grows with every extra person, so large rooms are best in Voice mode); each participant has a separate connection, remote audio output, and local volume control.
- The client reconnects its signaling WebSocket and rejoins its room after a dropped connection.
- The client uses Google's public STUN server. A TURN server may be needed for some networks; the ICE configuration is marked in `public/app.js`.
- Comments in `public/app.js` mark where future Opus refinements and chat signaling can be added.


## Audio priorities

Voice is sent with high priority and music with low priority (`applyAudioBitrate`), so when the upload is tight, voice is served first. The music bitrate per listener drops with room size: 128 kbps up to 3 other people, 96 kbps for 4 to 5, 64 kbps for 6 or more. The debug log line `audio diagnostics` shows `music=on|off` and `peers=N`, which makes it possible to compare voice loss, jitter and concealment with and without music.

## Accounts (stage A1)

Optional sign-in by email: Firebase Authentication keeps the email and password, the server (`accounts.js`) verifies the Firebase ID token and keeps the profile (nickname) in Firestore through `firebase-admin`. The client never talks to Firestore directly, so the Firestore rules deny all client access. Guest entry by room code stays as it was. Without the two environment variables below the accounts are simply switched off.

- `FIREBASE_SERVICE_ACCOUNT`: the service account key (JSON, or the same JSON in base64).
- `FIREBASE_WEB_CONFIG`: the web app config from the Firebase console (the `firebaseConfig` object, JSON or as copied).

Needs `npm install firebase-admin`. Tests: `node --test test/accounts.test.js`.

## Friends (stage A2)

Signed-in users with a nickname get a **Friends** button on the start screen. Search is exact and by nickname only (searching by email was removed so that nobody can check whether an address is registered), and the result shows only the nickname. Friend requests can be accepted, declined or cancelled, and friends can be removed. A friend request in the other direction accepts automatically. The lists and the online status update live: the client keeps a WebSocket to `/ws/account` (only open while signed in), the server checks the Firebase token and stores one `friendships` document per pair in Firestore. Limits: 200 friendships/requests per person, 40 actions per minute. Tests: `node --test test/friends.test.js`.

## Room invitations (stage A3)

While you are in a room, the Friends window shows **Invite to room** next to every friend who is online (there is also an **Invite a friend** button on the call screen). The friend gets an invitation card from your nickname with **Join** (the normal join-by-code flow, so a password-protected room still asks for the password) and **Decline**. Invitations go over the same `/ws/account` socket, so an offline friend gets nothing (push notifications are stage A4).

Server rules (`friends.js`): the inviter must really be in that room (the tab proves it with its room `clientId`, which is never sent to other participants), the recipient must be an accepted friend and online, and a locked or full room cannot be used for an invitation. Limits: one invitation per friend every 20 seconds, 10 invitations per minute per person, at most 5 waiting invitations per recipient. An invitation lives 10 minutes and disappears earlier when the room closes, when the friend declines it, or when the friendship ends. A newer invitation from the same friend replaces the older one. Tests: `node --test test/invites.test.js`.

## Push notifications (stage 5, Android)

The Android app gets a notification when someone sends you a friend request, accepts yours, or invites you to a room, even if the app is minimized or closed. While the app is on screen no push is sent (the invitation is already visible inside it).

- **How it works.** On sign-in the app asks for the notification permission once, gets an FCM token (`public/push.js`) and sends it over the already authenticated friends socket. The server (`push.js`) keeps tokens in Firestore (`pushTokens`, one document per token, at most 5 devices per person) and sends through firebase-admin. The text is in the language chosen in the app and contains only the nickname, never the room code. Tokens that Google reports as dead are deleted; signing out removes the token of that device.
- **Invites to offline friends.** If a friend is not connected but has a device registered for push, you can still invite them: the invitation waits 10 minutes and is also delivered when they open the app.
- **Limits.** The same event from the same person at most once per 30 seconds, at most 30 pushes per hour for one recipient.
- **Setup.** No new variables: the existing `FIREBASE_SERVICE_ACCOUNT` is used. In Google Cloud (the Firebase project) the *Firebase Cloud Messaging API* must be enabled (it is by default for new projects). If it is not available the server logs `[push] disabled` and everything works as before. Windows, iOS and the browser do not get push for now.

Tests: `node --test test/push.test.js`.

## Invite links that open the app

The invite link is still `https://socialka.onrender.com/?room=CODE`; the apps now take it over:

- **Android (App Links).** `AndroidManifest.xml` has a verified `https` intent-filter for the server host (path `/`). Android opens the link in the app only if the server proves it owns the app: `/.well-known/assetlinks.json` is generated from the server variable `ANDROID_CERT_SHA256` (SHA-256 fingerprint of `release.jks`, with or without colons, several values separated by commas). Without the variable the file answers 404 and links keep opening in the browser. `MainActivity` takes only the room code from the link (strict check) and builds the page address itself; if the app is already open it hands the code to the page (`window.socialkaOpenInvite`) instead of reloading, so a running call is not interrupted. Get the fingerprint in PowerShell: `keytool -list -v -keystore release.jks -alias socialka | Select-String "SHA256"`, then add it in Render → Environment. Verification happens when the APK is installed (and needs the server awake), so install after the variable is set; to repeat it: `adb shell pm verify-app-links --re-verify com.typhorsyx.socialka`. A debug-signed build has another fingerprint and will not be verified.
- **Windows (.exe).** The installed app registers the `socialka://` protocol on its first start. `socialka://join/CODE` brings the window forward and fills in the room code (also when the app was closed). When an invite link is opened in a Windows browser, the join form shows **Open in the Socialka app**. Rebuild and install the .exe once (`npm run dist` or a release) for this to work.
- **iPhone/iOS** is skipped: Universal Links need a paid Apple Developer account; the link opens in Safari as before.

Logic and tests: `applinks.js`, `electron/invite-link.js`, `node --test test/invite-links.test.js`.

## Remembered sign-in and Google (stage G1)

The sign-in stays on the device between launches (Firebase local persistence, set explicitly in `public/account.js`); the last known nickname is cached in `localStorage` so the account card shows it at once while the server wakes up. **Sign out** forgets everything. In the browser there is a **Continue with Google** button (a pop-up, the Google account chooser); a Google account has a confirmed email, so only the nickname step follows. The button is hidden where Google refuses embedded windows: the Android app, Electron and in-app browsers of social networks (stages G2 and G3 cover them).

Firebase console setup: Authentication, Sign-in method, enable **Google** (choose a support email); Authentication, Settings, Authorized domains, add `socialka.onrender.com`.

## Google sign-in in the Android app (stage G2)

The Android app (Capacitor, loads the live site) signs in with Google through the native plugin `@capacitor-firebase/authentication` (`skipNativeAuth: true` in `capacitor.config.json`): the plugin shows the system Google account chooser and returns an ID token, `public/account.js` passes it to the same Firebase JS sign-in as in the browser. An APK built without the plugin simply does not show the Google button. Setup: Firebase console, Project settings, add an Android app with package `com.typhorsyx.socialka`, add the SHA-1 and SHA-256 of every keystore that signs APKs (`cd android; .\gradlew signingReport`), then download `google-services.json` into `android/app/`. Then `npm install -D @capacitor-firebase/authentication firebase`, `npx cap sync android` and rebuild the APK. `rgcfaIncludeGoogle = true` in `android/variables.gradle` turns on the Google provider of the plugin.

## Screen sharing

Every participant of a room can share their screen (the **Share** button on the call bar). Several people can share at once; the server limits it with `MAX_SCREEN_SHARES` (default 4). Viewers see the shared screens as tiles above the participants: click a tile to focus it, expand, go fullscreen, open Picture-in-Picture, switch 1:1/Fit, change the volume or stop watching (then the sharer stops sending the picture to you).

How it works: the first offer of every pair already contains two extra transceivers (screen video and screen audio), so starting or stopping a share is only `replaceTrack` — no renegotiation, no glare. The server only keeps the list of sharers (`screens` messages) and relays `screen-watch`.

Quality: **Clarity** (text, code, slides: up to 1440p/30) or **Smoothness** (video, games: up to 1080p/60), switchable during the share. The bitrate budget is split between the viewers and the resolution/frame rate drop step by step; VP9 is preferred, with a faster start bitrate. Logic and tests: `public/screen-core.js`, `node --test test/screen-core.test.js test/screen.test.js`.

Limits and notes:
- The network is a full mesh, so the sharer uploads one stream per viewer. For large rooms an SFU would be needed.
- Android/iOS apps and mobile browsers can only watch.
- The Windows app has its own source picker; rebuild it (`npm run dist`) to share from it. Older installed builds can still watch.
- Use headphones when sharing sound, otherwise the call audio can echo.

## Camera

Every participant can show their camera to the room (the camera button on the call bar; it is hidden where the browser has no camera access, for example on plain `http://`). **Pressing the button never turns the camera on for the room.** It opens a "get ready" sheet with a private preview ("Only you see this"), a **Front / Back** choice on phones and a camera list on computers, and a mirror switch (only changes how you see yourself). The camera goes live only after **Show me to everyone**; the safe button (Cancel) has the focus when the sheet opens. Turning it off is one tap on the call bar or on your own tile. While the camera is on, your tile has **Switch camera** (front/back or the next device, without renegotiation), **Expand** and **Turn off**. Everybody else sees tiles above the participants: tap one to enlarge it, or switch the picture off for yourself with the eye button (then the owner stops sending it to you).

Rules: at most `MAX_CAMERAS` (default 6) cameras at once, the server refuses more. The host can switch off somebody's camera (**Turn off camera** in room settings). The camera turns itself off when the person leaves, when the device stops it, and on phones and in the Android app when the app goes to the background (a note is shown on return). Nothing is recorded; the picture goes peer to peer like voice and screens.

How it works: the first offer of every pair has one more video transceiver for the camera (after the two screen ones), so on/off/flip is `replaceTrack` only. The server keeps the list of cameras (`cameras` messages, `camera-start/stop/watch/kick`). The upload budget (about 2.4 Mbps in total, at most 1.2 Mbps per viewer, 720p down to 240p) is split between the viewers. An older client has no camera transceiver and simply cannot show or see cameras. Logic and tests: `public/camera-core.js`, `node --test test/camera-core.test.js test/camera.test.js`.

Native apps: Android needs the `CAMERA` permission (added to `AndroidManifest.xml`, the camera stays optional), iOS gets `NSCameraUsageDescription` from `ios-native/apply.py`, and the Windows app already allows `media`. Native changes need a new APK / build; the web part arrives with a normal deploy. `Permissions-Policy` now contains `camera=(self)`.

## Keeping the free Render server awake

A free Render web service goes to sleep after 15 minutes without inbound traffic (HTTP requests or WebSocket messages; its own outgoing requests do not count) and needs about a minute to wake up. A call keeps it awake by itself, so only idle periods matter. No code is needed: an outside monitor requests `https://socialka.onrender.com/health` every 10 minutes (the answer is the text `ok`; `GET` and `HEAD` both work).

1. Create a free account at UptimeRobot or cron-job.org.
2. Add an HTTP(S) monitor / cron job for `https://socialka.onrender.com/health`, interval 10 minutes or less (never more than 14).
3. Optional: in Render → the service → Settings → Health Check Path set `/health`.

Limits to remember: Render gives 750 free instance hours per workspace per month, which is one service running all the time (31 days = 744 h). A second free web service in the same workspace would use up the hours, and then all free services are suspended until the next month. Rooms live in server memory, so a restart still drops them. Render's terms for the free tier can change; check https://render.com/docs/free before relying on this. Test: `node --test test/health.test.js`.

## Releases (exe, apk, ipa on GitHub)

`npm run release -- patch` (or `minor`, `major`, `1.4.0`) bumps the version in `package.json`, commits, creates the tag `vX.Y.Z` and pushes both. The tag starts `.github/workflows/release.yml`, which builds the Windows installer (`Socialka-Setup-X.exe`), the Android APK (`Socialka-X.apk`) and the unsigned iOS IPA (`Socialka-X-unsigned.ipa`) on GitHub's runners and attaches them to the Release `vX.Y.Z` (https://github.com/Typhorsyx/Socialka/releases). The Android `versionName` and `versionCode` come from the tag (`1.2.3` → code `10203`), the same version goes into the exe and the ipa. "Run workflow" on the Actions page builds the files as artifacts without publishing.

Android signing: without a keystore the APK is debug-signed, and its signature differs between builds, so it cannot be installed over the previous one. Create a keystore once (`keytool -genkeypair -v -keystore release.jks -alias socialka -keyalg RSA -keysize 2048 -validity 10000`), keep it safe, and add the repository secrets `ANDROID_KEYSTORE_BASE64` (`base64 -w0 release.jks`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. The Firebase SHA-1 must be the one of this keystore.

Local `npm run dist` and `gradlew assembleDebug` still work as before; they only do not publish anything.

## Security headers and WebSocket Origin check

Every response carries `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, HSTS (over HTTPS) and a Content-Security-Policy (`security.js`). The CSP starts in **report-only** mode (violations are only printed in the browser console). After checking sign-in and a call, set `CSP_MODE=enforce` on Render to turn it on. WebSocket connections from a foreign `Origin` are refused with 403; add extra allowed origins with `ALLOWED_ORIGINS` (comma-separated). Tests: `node --test test/headers.test.js`.

## Mute indicator and call bar

The Mute button shows a microphone icon (crossed out while muted) next to its label, Leave call has an icon too. Everybody in the room sees a crossed-out microphone next to a participant who muted themselves: the client sends `{type:'mute', muted}`, the server keeps the flag on the member and relays `peer-muted` (and includes `muted` in the peer list for people who join later). It is only an indicator, audio is still muted on the sender's side. `/api/rooms/:code` is limited to 30 requests per minute per IP. Tests: `node --test test/mute.test.js`.

## Battery and heat

Settings, Advanced has **Keep the screen on during calls**. The screen wake lock is the biggest battery and heat cost of a long call, so in the Android app (which has the microphone foreground service) it is off by default; browsers and iPhone keep it on because they need it to keep the microphone alive. The choice is remembered on the device. The speaking indicator, connection statistics and music progress bar also pause while the page is hidden.

## Sliders

Every slider kind has its own look (`rng-voice`, `rng-music`, `rng-level`, `rng-seek`, `rng-screen` in `style.css`). The filled part and the percent label (0–100%, for voice, music volume and the level sent to everyone) are set by `paintRange()` in `app.js`; call it after changing a slider's value from code. `firestore.rules` holds the Firestore rules (deny everything, the server uses firebase-admin); publish it in Firebase, Firestore, Rules.

## Delete account and privacy policy

**Account → Delete account** removes the profile, nickname, photo, friendships (friends' lists update at once), push tokens and the Firebase sign-in (`DELETE /api/account` with `{"confirm":"delete"}`, 3 per minute). The order is Firestore first, Firebase Auth last, so a failure in the middle can simply be retried. The privacy policy (English, Ukrainian) is the static page `public/privacy.html`, linked from the account sheet; update its date when the data handling changes.

## Animated avatars (GIF)

In **Your account** the photo can be a GIF (up to 8 MB). The server (`avatar-gif.js`, library `sharp`) turns it into a light animated WebP (up to 160x160, capped at 300 KB, quality lowered automatically if needed) and keeps the first frame as a JPEG. The same avatar address serves the WebP to browsers that accept it and the JPEG to everything else; with the system "reduce motion" setting the first frame is shown. Limits: up to 300 frames, and one conversion at a time to save memory on small hosts. If `sharp` cannot be loaded, normal photos keep working and GIFs are rejected.

## Hotkeys and push-to-talk (desktop)

**Settings → Hotkeys** (desktop app and desktop browsers). In the Windows app the **microphone on/off** shortcut is global and works even when the window is minimized; the default is `Ctrl+Shift+M`. Click the button, press a new combination (it needs Ctrl, Alt or Shift plus a key), Esc cancels. If another program already uses the combination, the old one stays. The shortcut is kept in `desktop-settings.json` (`muteHotkey`), registered by `electron/main.js` and validated by `public/hotkeys-core.js` on both sides.

**Push-to-talk** keeps the microphone off until the chosen key is held (default `V`, any single key). It is stored per device in `localStorage`, and it works while the Socialka window is focused: Windows reports global key presses to an app but not releases, so a global push-to-talk for games would need a native hook (for example `uiohook-napi`), which is not included. Losing focus releases the key at once. The key is ignored while typing in a text field, except for Ctrl/Shift/Alt, F-keys and Caps Lock. Tests: `node --test test/hotkeys-core.test.js`.

The new IPC calls (`getMuteHotkey`, `setMuteHotkey`) need a rebuilt `.exe` (`npm run release -- minor`); an older `.exe` loads the new client and shows only push-to-talk.

## Guide (interactive tour)

`public/tour.js` runs an animated tour: the screen is dimmed, the needed element is highlighted and a card explains it (Back / Next, progress dots, arrow keys, Esc). There are two tours: **lobby** (name, account, language, join / create, settings, hotkeys) shows on the first start, and **call** (room code, invite, participants, microphone, music, screen sharing, chat, leaving) shows the first time a room is joined. It can be skipped at any time (button, ×, Esc), which marks both tours as seen. **Settings → Guide → Show the guide again** replays the tour for the current screen (the lobby tour inside the lobby, the call tour inside a room).

What was seen is kept per device in `localStorage` (`socialka-tour`). To show the tour again to everybody after an update with new features, raise `TOUR_VERSION` in `public/tour.js` (and add the new steps to `STEPS`; texts are English keys translated in `public/i18n.js`). Steps whose element is not on the device (for example screen sharing on a phone) are skipped automatically. Manual start from the console: `socialkaTour.start('lobby', { force: true })`.

## Call screen layout

`public/call-ui.js` and the "Call screen" block at the end of `public/style.css`. On a laptop (window 980 px or wider) the call uses two columns: invite and participants on the left, music on the right (while a screen is shared the existing wide layout with the picture is used instead); phones keep one column. The **room code** is hidden by default (dots) so it does not leak into a screen share: tap it to show, tap again to copy, the eye button hides it again (the choice is kept in `localStorage`, `socialka-code-visible`). The **invite card** folds itself when somebody else joins and opens again when you are alone; the arrow button toggles it by hand. Your own card has only the "You" badge (no second "You" line), the leave button says "Leave".
