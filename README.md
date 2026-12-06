# Socialka (stage 8a)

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

The app is available in Ukrainian, English and Russian. The language is chosen automatically from the browser, can be changed from the header (UA / EN / RU) or in Settings, and is remembered on the device. All texts live in `public/i18n.js` (the English text is the key). To add a language, add a dictionary there and its code to `I18N_LANGUAGES` and the header select.

**Settings** (gear in the header, in the lobby and in a call): language, sound quality (Voice / High quality), microphone, speaker, playback buffer, room settings and participants (only in a call), and an Advanced section with connection details and the connection log. The call screen itself only has the room, invite, participants, music, and the Mute / Leave buttons.

## Music player (stage 8a)

In a call, open **Music**. One participant at a time is the **DJ** (tap **Become DJ**; the host can take the role over). The DJ adds audio files (mp3, m4a, ogg, wav, flac, ...) to a library that is stored on their own device in IndexedDB, builds a queue, and controls play/pause, previous/next and seeking. The music travels on a dedicated second audio track of every peer connection (stereo Opus, 128 kbps), so it is never mixed into the microphone. Each listener has their own **Music volume** slider; the DJ also has **Level for everyone**. Listeners see the title, queue position and progress. Use headphones as DJ so the music does not leak into the microphone. The library and queue stay on the device; nothing is uploaded to the server, which only relays who the DJ is and the playback status. Debug shows `music diagnostics` lines; the voice loss/jitter/buffer numbers exclude the music track.

## Android app

Android builds require Node.js 20 or newer and Android Studio with an Android SDK. From the project folder, run `npx cap sync android`, then run `cd android; .\gradlew assembleDebug` in PowerShell. The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Transfer the APK to the phone, allow installs from that source when Android prompts, then open the APK to install it. The app loads its web client from the configured Render server URL, so web-only updates arrive without rebuilding; native code or permission changes require building and installing a new APK. Render's free service may be asleep, so the first connection can be delayed while it cold-starts.

## Background behavior

In the PWA, Socialka uses Media Session controls for mute/unmute and hangup, and starts a separate silent keep-alive audio element from the Join action. The app logs page visibility and local microphone state and retries audio recovery when it returns to the foreground. Background calling remains subject to browser and operating-system limits: iOS suspends the microphone when the app is backgrounded or the screen locks, and Android PWA playback does not guarantee that the app stays active. The Capacitor Android app adds a microphone foreground service; the web PWA still has no native foreground service.

## Notes

- Create a room to get a short shareable code and optional invite link, or join an existing room by code. Rooms support two to four participants; the creator is host and can edit the room name, limit, default audio mode, password and lock state, or remove participants. If the host leaves, the role passes to the longest-present remaining participant. Room settings and salted password hashes live in server memory and are removed when the room becomes empty.
- Rooms support up to four participants with a full-mesh audio connection; each participant has a separate connection, remote audio output, and local volume control.
- The client reconnects its signaling WebSocket and rejoins its room after a dropped connection.
- The client uses Google's public STUN server. A TURN server may be needed for some networks; the ICE configuration is marked in `public/app.js`.
- Comments in `public/app.js` mark where future Opus refinements and chat signaling can be added.
