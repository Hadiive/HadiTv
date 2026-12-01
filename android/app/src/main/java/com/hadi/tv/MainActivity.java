package com.hadi.tv;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

public class MainActivity extends Activity {
    private WebView web;
    private LocalServer server;
    private long lastBack;
    private int port;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemBars();

        server = new LocalServer(getAssets());
        try {
            port = server.start(8765);
        } catch (Exception e) {
            Toast.makeText(this, "ما قدر يشغل السيرفر الداخلي", Toast.LENGTH_LONG).show();
            finish();
            return;
        }

        makeWeb();
    }

    /** نبني الواجهة. لو انهارت (نقص ذاكرة بالتلفزيون) نبنيها من جديد بدل ما يقفل التطبيق. */
    private void makeWeb() {
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setUserAgentString(s.getUserAgentString() + " HadiTV-TV");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                return !"127.0.0.1".equals(u.getHost());   // ما نطلع من التطبيق
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view != web) return true;
                try { setContentView(new View(MainActivity.this)); view.destroy(); } catch (Exception ignored) { }
                web = null;
                view.postDelayed(() -> { if (!isFinishing()) { makeWeb(); Toast.makeText(MainActivity.this, "رجعنا شغّلنا الواجهة", Toast.LENGTH_SHORT).show(); } }, 300);
                return true;
            }
        });
        // نرسم الواجهة بعرض 1920 دايمًا (أغلب التلفزيونات تعرض الصفحة بعرض 960 فتطلع مكبّرة)
        int screenW = getResources().getDisplayMetrics().widthPixels;
        int screenH = getResources().getDisplayMetrics().heightPixels;
        web.setInitialScale(Math.max(1, Math.round(Math.max(screenW, screenH) * 100f / 1920f)));
        setContentView(web);
        web.requestFocus();
        web.loadUrl("http://127.0.0.1:" + port + "/");
    }

    private void hideSystemBars() {
        View d = getWindow().getDecorView();
        d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    /** أزرار الريموت الخاصة (تقليب القنوات / الإعادة). */
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        if (web != null && e.getAction() == KeyEvent.ACTION_DOWN) {
            switch (e.getKeyCode()) {
                case KeyEvent.KEYCODE_CHANNEL_UP:
                case KeyEvent.KEYCODE_PAGE_UP:
                    web.evaluateJavascript("window.zap && zap(-1)", null); return true;
                case KeyEvent.KEYCODE_CHANNEL_DOWN:
                case KeyEvent.KEYCODE_PAGE_DOWN:
                    web.evaluateJavascript("window.zap && zap(1)", null); return true;
                case KeyEvent.KEYCODE_MEDIA_REWIND:
                    web.evaluateJavascript("window.replay && replay()", null); return true;
                case KeyEvent.KEYCODE_MENU:
                case KeyEvent.KEYCODE_SETTINGS:
                    web.evaluateJavascript("window.openSettings && openSettings()", null); return true;
                default:
            }
        }
        return super.dispatchKeyEvent(e);
    }

    /** زر الرجوع: الواجهة تقرر (تسكر نافذة / ترجع للقنوات)، وإلا ضغطتين للخروج. */
    @Override
    public void onBackPressed() {
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("window.hadiBack ? hadiBack() : false", v -> {
            if ("true".equals(v)) return;
            long now = System.currentTimeMillis();
            if (now - lastBack < 2000) finish();
            else { lastBack = now; Toast.makeText(this, "اضغط رجوع مرة ثانية للخروج", Toast.LENGTH_SHORT).show(); }
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) web.evaluateJavascript("typeof vA !== 'undefined' && vA.pause()", null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.evaluateJavascript("if (typeof cur !== 'undefined' && cur && document.body.classList.contains('watching')) playMain(cur, true)", null);
    }

    @Override
    protected void onDestroy() {
        if (web != null) { web.stopLoading(); web.destroy(); }
        if (server != null) server.stop();
        super.onDestroy();
    }
}
