package ir.metrobase.router;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.GeolocationPermissions;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceResponse;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * متروبَس — offline WebView wrapper with the LiveFareBridge native HTTP bridge.
 *
 * زنجیره کرایه آنلاین اسنپ/تپسی (تحقیق زنده ۱۰ دی ۲۰۲۶):
 *  هر دو API قیمت فقط با لاگین مسافر جواب می‌دهند و CORS ندارند برای origin
 *  ما؛ پس JS اپ از طریق پل بومی (HttpURLConnection — بدون محدودیت CORS)
 *  درخواست‌ها را به همین دو دامنه رسمی می‌فرستد.
 *
 * Security notes (audit-driven):
 *  - App content through androidx.webkit WebViewAssetLoader over
 *    https://appassets.androidplatform.net (no file:// origin).
 *  - The native bridge only allows the two ride-hail API hosts:
 *    oauth-passenger.snapp.site, app.snapp.taxi, api.tapsi.cab,
 *    accounts.tapsi.ir. Anything else is rejected.
 *  - No cookies/tokens are stored natively; tokens live in the app's
 *    localStorage only.
 */
public class MainActivity extends Activity {

    private static final int REQ_LOCATION = 1001;
    private WebView web;
    private GeolocationPermissions.Callback pendingGeoCallback;
    private String pendingGeoOrigin;

    /* host allowlist for the native HTTP bridge (audit fix: never a wildcard) */
    private static final String[] BRIDGE_HOSTS = {
        "oauth-passenger.snapp.site",
        "app.snapp.taxi",
        "api.tapsi.cab",
        "arapi.tapsi.cab",
        "accounts.tapsi.ir",
        "accounts-api.tapsi.ir",
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0B1220);
        setContentView(web);

        final androidx.webkit.WebViewAssetLoader assetLoader =
                new androidx.webkit.WebViewAssetLoader.Builder()
                        .addPathHandler("/assets/", new
                                androidx.webkit.WebViewAssetLoader.AssetsPathHandler(this))
                        .build();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setGeolocationEnabled(true);
        s.setSupportZoom(false);
        s.setDisplayZoomControls(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost() == null ? "" : u.getHost();
                if ("https".equals(u.getScheme()) && "appassets.androidplatform.net".equals(host))
                    return false;
                if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                    return true;
                }
                return true;
            }
            @Override
            public WebResourceResponse shouldInterceptRequest(
                    WebView view, WebResourceRequest req) {
                return assetLoader.shouldInterceptRequest(req.getUrl());
            }
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                /* offline-first: live fetch failures never take the app down */
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin,
                    GeolocationPermissions.Callback callback) {
                Uri u = Uri.parse(origin == null ? "" : origin);
                boolean appOrigin = "https".equals(u.getScheme())
                        && "appassets.androidplatform.net".equals(u.getHost());
                if (!appOrigin) { callback.invoke(origin, false, false); return; }
                if (hasLocationPermission()) { callback.invoke(origin, true, false); }
                else {
                    pendingGeoCallback = callback;
                    pendingGeoOrigin = origin;
                    requestPermissions(new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
                }
            }
        });

        /* ==== native HTTP bridge (no CORS) — exposed as window.LiveFareBridge ==== */
        web.addJavascriptInterface(new Object() {
            @android.webkit.JavascriptInterface
            public String request(String urlStr, String method, String headersJson, String body) {
                try {
                    URL u = new URL(urlStr);
                    String host = u.getHost() == null ? "" : u.getHost();
                    boolean allowed = false;
                    for (String h : BRIDGE_HOSTS) if (h.equals(host)) allowed = true;
                    if (!allowed)
                        return "{\"status\":0,\"body\":\"bridge: host not allowed\"}";
                    if (!"https".equals(u.getProtocol()))
                        return "{\"status\":0,\"body\":\"bridge: https only\"}";

                    HttpURLConnection c = (HttpURLConnection) u.openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(20000);
                    c.setRequestMethod(method == null || method.isEmpty() ? "GET" : method.toUpperCase());
                    JSONObject hs = new JSONObject(headersJson == null || headersJson.isEmpty() ? "{}" : headersJson);
                    Iterator<String> it = hs.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = hs.getString(k);
                        if (k.toLowerCase().equals("content-type")) continue; // set below
                        c.setRequestProperty(k, v);
                    }
                    if (body != null && !body.isEmpty()) {
                        c.setDoOutput(true);
                        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        OutputStream os = c.getOutputStream();
                        os.write(body.getBytes("UTF-8"));
                        os.close();
                    }
                    int status = c.getResponseCode();
                    InputStream in = (status >= 400) ? c.getErrorStream() : c.getInputStream();
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    if (in != null) {
                        byte[] buf = new byte[8192]; int n;
                        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                        in.close();
                    }
                    List<String> cookieList = new ArrayList<>();
                    String cookies = "";
                    List<String> ck = c.getHeaderFields().get("Set-Cookie");
                    if (ck != null) cookies = android.text.TextUtils.join(";", ck);
                    JSONObject out = new JSONObject();
                    out.put("status", status);
                    out.put("body", bo.toString("UTF-8"));
                    if (!cookies.isEmpty()) out.put("setCookie", cookies);
                    return out.toString();
                } catch (Exception e) {
                    try {
                        JSONObject out = new JSONObject();
                        out.put("status", 0);
                        out.put("body", "bridge: " + e.getMessage());
                        return out.toString();
                    } catch (Exception e2) { return "{\"status\":0,\"body\":\"bridge error\"}"; }
                }
            }
        }, "LiveFareBridge");

        web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        web.loadUrl("https://appassets.androidplatform.net/assets/android_asset/index.html");

        if (!hasLocationPermission()) {
            requestPermissions(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_LOCATION && pendingGeoCallback != null) {
            boolean granted = false;
            for (int r : results) if (r == PackageManager.PERMISSION_GRANTED) granted = true;
            pendingGeoCallback.invoke(pendingGeoOrigin, granted, false);
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
