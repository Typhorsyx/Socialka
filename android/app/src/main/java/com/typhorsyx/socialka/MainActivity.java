package com.typhorsyx.socialka;

import android.content.Intent;
import android.graphics.PorterDuff;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import com.getcapacitor.BridgeActivity;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.util.Locale;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    // Must match server.url in capacitor.config.json.
    private static final String SERVER_URL = "https://socialka.onrender.com";
    // The server answered /health, so the app page is (or is about to be) ready. If the web client still has not
    // called hideSplash(), the wake-up screen goes away by itself: quickly when the page was already loaded,
    // a bit later when the page had to be reloaded after the server woke up.
    private static final long SPLASH_MAX_NO_RELOAD_MS = 2500;
    private static final long SPLASH_MAX_AFTER_RELOAD_MS = 7000;

    // Invite links: https://<SERVER_URL host>/?room=CODE (App Links, see the intent-filter in AndroidManifest.xml).
    private static final Pattern ROOM_CODE = Pattern.compile("^[A-Za-z0-9]{3,16}$");

    private static final int STATE_OK = 0;
    private static final int STATE_WAKING = 1;
    private static final int STATE_OFFLINE = 2;

    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private FrameLayout splashView;
    private TextView splashTitle;
    private TextView splashText;
    private TextView splashTimer;
    private boolean splashDone = false; // UI thread only
    private volatile boolean wakeStop = false;
    private long wakeStartedAt;
    private String lang = "en";
    // The page the WebView must show after the server woke up: the root, or the invite link the app was opened with.
    private String launchUrl = SERVER_URL;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CallServicePlugin.class);
        registerPlugin(AppIconPlugin.class);
        super.onCreate(savedInstanceState);
        // Only a fresh launch: after the system re-creates the activity the same intent must not join the room again.
        String inviteCode = savedInstanceState == null ? inviteCodeFrom(getIntent()) : null;
        if (inviteCode != null) {
            launchUrl = SERVER_URL + "/?room=" + inviteCode;
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) webView.loadUrl(launchUrl);
        }
        String language = Locale.getDefault().getLanguage();
        if ("uk".equals(language) || "ru".equals(language)) lang = language;
        wakeStartedAt = System.currentTimeMillis();
        showWakeSplash();
        startWakeThread();
    }

    // The app is already running (launchMode singleTask) and the person tapped another invite link.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        final String code = inviteCodeFrom(intent);
        if (code == null || getBridge() == null) return;
        final WebView webView = getBridge().getWebView();
        if (webView == null) return;
        final String url = SERVER_URL + "/?room=" + code;
        if (!splashDone) {
            // The server is still waking up: the reload after that must open the invite, not the root page.
            launchUrl = url;
            webView.loadUrl(url);
            return;
        }
        // The page is open: do not reload it (a call may be running), hand the code to the web client instead.
        // The code only contains letters and digits, so it is safe to put into the script.
        String script = "(function(){if(window.socialkaOpenInvite){window.socialkaOpenInvite('" + code + "');return 1;}return 0;})()";
        webView.evaluateJavascript(script, new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String result) {
                if (!"1".equals(result)) webView.loadUrl(url);
            }
        });
    }

    // Returns the room code from an App Link intent, or null. Only our own host and a strictly checked code are accepted;
    // the page address is always built by the app itself, never taken from the intent.
    private String inviteCodeFrom(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return null;
        Uri data = intent.getData();
        if (data == null || !"https".equals(data.getScheme())) return null;
        String host = Uri.parse(SERVER_URL).getHost();
        if (host == null || !host.equalsIgnoreCase(data.getHost())) return null;
        String code = data.getQueryParameter("room");
        if (code == null) return null;
        code = code.trim();
        return ROOM_CODE.matcher(code).matches() ? code.toUpperCase(Locale.ROOT) : null;
    }

    @Override
    public void onPause() {
        super.onPause();
        // Keep the WebView JavaScript and call connection alive while the microphone service runs.
        if (getBridge() != null) {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.onResume();
                webView.resumeTimers();
            }
        }
    }

    @Override
    public void onDestroy() {
        wakeStop = true;
        uiHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    // Capacitor's BridgeWebChromeClient grants AUDIO_CAPTURE after Android RECORD_AUDIO is granted.

    // ---------- wake-up screen (the free Render server sleeps and shows its own loading page) ----------

    private String tr(String uk, String ru, String en) {
        if ("uk".equals(lang)) return uk;
        if ("ru".equals(lang)) return ru;
        return en;
    }

    private void showWakeSplash() {
        float d = getResources().getDisplayMetrics().density;
        FrameLayout root = new FrameLayout(this);
        root.setClickable(true);
        root.setFocusable(true);
        root.setElevation(100f * d);
        root.setBackground(new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM, new int[] { 0xFF17143A, 0xFF10304A }));

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = (int) (32 * d);
        box.setPadding(pad, pad, pad, pad);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher_round);
        box.addView(logo, new LinearLayout.LayoutParams((int) (96 * d), (int) (96 * d)));

        ProgressBar progress = new ProgressBar(this);
        progress.setIndeterminate(true);
        progress.getIndeterminateDrawable().setColorFilter(0xFF92ECD4, PorterDuff.Mode.SRC_IN);
        LinearLayout.LayoutParams progressParams = new LinearLayout.LayoutParams((int) (36 * d), (int) (36 * d));
        progressParams.topMargin = (int) (22 * d);
        box.addView(progress, progressParams);

        splashTitle = new TextView(this);
        splashTitle.setTextColor(0xFFECEAFF);
        splashTitle.setTextSize(22f);
        splashTitle.setGravity(Gravity.CENTER);
        splashTitle.setText(tr("Підключення…", "Подключение…", "Connecting…"));
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleParams.topMargin = (int) (22 * d);
        box.addView(splashTitle, titleParams);

        splashText = new TextView(this);
        splashText.setTextColor(0xFFB9B5DD);
        splashText.setTextSize(15f);
        splashText.setGravity(Gravity.CENTER);
        splashText.setMaxWidth((int) (320 * d));
        splashText.setLineSpacing(0f, 1.15f);
        LinearLayout.LayoutParams textParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        textParams.topMargin = (int) (10 * d);
        box.addView(splashText, textParams);

        splashTimer = new TextView(this);
        splashTimer.setTextColor(0xFF8F8BB8);
        splashTimer.setTextSize(14f);
        splashTimer.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams timerParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        timerParams.topMargin = (int) (12 * d);
        box.addView(splashTimer, timerParams);

        root.addView(box, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        splashView = root;
        addContentView(root, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        uiHandler.postDelayed(timerTick, 1000);
    }

    private final Runnable timerTick = new Runnable() {
        @Override
        public void run() {
            if (splashDone || splashTimer == null) return;
            long seconds = (System.currentTimeMillis() - wakeStartedAt) / 1000;
            if (seconds >= 3) {
                splashTimer.setText(String.format(Locale.US, "%d:%02d", seconds / 60, seconds % 60));
            }
            uiHandler.postDelayed(this, 1000);
        }
    };

    private void updateWakeStatus(int state) {
        if (splashDone || splashTitle == null) return;
        long seconds = (System.currentTimeMillis() - wakeStartedAt) / 1000;
        if (state == STATE_OFFLINE) {
            splashTitle.setText(tr("Немає зʼєднання", "Нет соединения", "No connection"));
            splashText.setText(tr(
                "Перевірте інтернет, ми повторюємо спробу кожні кілька секунд.",
                "Проверьте интернет, мы повторяем попытку каждые несколько секунд.",
                "Check your internet; we retry every few seconds."));
        } else {
            splashTitle.setText(tr("Сервер прокидається", "Сервер просыпается", "The server is waking up"));
            String text = tr(
                "Безкоштовний сервер засинає, коли ним давно не користувалися. Зазвичай це триває до хвилини, Socialka відкриється сама.",
                "Бесплатный сервер засыпает, когда им давно не пользовались. Обычно это занимает до минуты, Socialka откроется сама.",
                "The free server sleeps when nobody has used it for a while. This usually takes up to a minute, and Socialka will open by itself.");
            if (seconds >= 90) {
                text += " " + tr("Довше, ніж зазвичай. Зачекайте ще трохи.",
                    "Дольше обычного. Подождите ещё немного.",
                    "Taking longer than usual. Please wait a little more.");
            }
            splashText.setText(text);
        }
    }

    // The server answered /health with "ok". If it had to be woken up, the WebView most likely holds Render's
    // loading page, so the real app is loaded again; the web client then calls hideSplash() when it is ready.
    private void onServerReady(boolean needReload) {
        if (wakeStop || splashDone) return;
        if (needReload && getBridge() != null) {
            WebView webView = getBridge().getWebView();
            if (webView != null) webView.loadUrl(launchUrl);
        }
        if (splashTitle != null) {
            splashTitle.setText(tr("Підключення…", "Подключение…", "Connecting…"));
            splashText.setText("");
        }
        uiHandler.postDelayed(new Runnable() {
            @Override
            public void run() { hideWakeSplash(); }
        }, needReload ? SPLASH_MAX_AFTER_RELOAD_MS : SPLASH_MAX_NO_RELOAD_MS);
    }

    // Called from the web client (CallServicePlugin.hideSplash) or by the fallback timer.
    public void hideWakeSplash() {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (splashDone || splashView == null) return;
                splashDone = true;
                wakeStop = true;
                uiHandler.removeCallbacksAndMessages(null);
                final FrameLayout view = splashView;
                splashView = null;
                view.animate().alpha(0f).setDuration(250).withEndAction(new Runnable() {
                    @Override
                    public void run() {
                        ViewGroup parent = (ViewGroup) view.getParent();
                        if (parent != null) parent.removeView(view);
                    }
                }).start();
            }
        });
    }

    private void startWakeThread() {
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                boolean everFailed = false;
                while (!wakeStop) {
                    long attemptStart = System.currentTimeMillis();
                    final int state = checkServer();
                    if (wakeStop) return;
                    if (state == STATE_OK) {
                        final boolean slow = everFailed || System.currentTimeMillis() - attemptStart > 3000;
                        uiHandler.post(new Runnable() {
                            @Override
                            public void run() { onServerReady(slow); }
                        });
                        return;
                    }
                    everFailed = true;
                    uiHandler.post(new Runnable() {
                        @Override
                        public void run() { updateWakeStatus(state); }
                    });
                    try { Thread.sleep(2000); } catch (InterruptedException interrupted) { return; }
                }
            }
        }, "socialka-wake");
        thread.setDaemon(true);
        thread.start();
    }

    // STATE_OK only when our own /health answered "ok"; Render's loading page is HTML and does not count.
    private int checkServer() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(SERVER_URL + "/health").openConnection();
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Cache-Control", "no-cache");
            int code = connection.getResponseCode();
            InputStream in = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            String body = "";
            if (in != null) {
                byte[] buffer = new byte[64];
                int read = in.read(buffer);
                if (read > 0) body = new String(buffer, 0, read, "UTF-8").trim();
                in.close();
            }
            return code == 200 && "ok".equals(body) ? STATE_OK : STATE_WAKING;
        } catch (SocketTimeoutException timeout) {
            return STATE_WAKING; // the connection works, the server just has not answered yet
        } catch (Exception error) {
            return STATE_OFFLINE;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
