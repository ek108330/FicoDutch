package io.github.ek108330.ficodutch;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.provider.MediaStore;
import android.view.DisplayCutout;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

public final class MainActivity extends Activity {
    private static final String GAME_HOST = "ficodutch-preprod.onrender.com";
    private static final String GAME_URL = "https://" + GAME_HOST + "/";
    private static final String OFFLINE_PREFIX = "/__noknok_offline__/";
    private static final Uri GAME_ORIGIN = Uri.parse("https://" + GAME_HOST);
    private static final int PICK_AVATAR = 1;
    private View screen;
    private FrameLayout browserContainer;
    private View loading;
    private View loadError;
    private TextView errorMessage;
    private WebView browser;
    private OnBackInvokedCallback backCallback;
    private ValueCallback<Uri[]> photoSelection;
    private Insets safeInsets = Insets.NONE;
    private Insets fullInsets = Insets.NONE;
    private int keyboardBottom;
    private WebMessagePort homeLayout;
    private boolean homeBehindBars;
    private boolean foreground;
    private ConnectivityManager connectivity;
    private final ConnectivityManager.NetworkCallback connection = new ConnectivityManager.NetworkCallback() {
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
            runOnUiThread(() -> sendNetworkState(capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)));
        }

        @Override public void onLost(Network network) {
            runOnUiThread(MainActivity.this::sendNetworkState);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        screen = findViewById(R.id.screen);
        browserContainer = findViewById(R.id.browser_container);
        loading = findViewById(R.id.loading);
        loadError = findViewById(R.id.load_error);
        errorMessage = findViewById(R.id.error_message);
        findViewById(R.id.retry).setOnClickListener(view -> loadGame());

        configureSystemBars();
        screen.setOnApplyWindowInsetsListener((view, insets) -> applyWindowInsets(insets));
        screen.requestApplyInsets();
        connectivity = getSystemService(ConnectivityManager.class);
        connectivity.registerDefaultNetworkCallback(connection);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = this::goBackInGame;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_OVERLAY, backCallback);
        }
        loadGame();
    }

    @SuppressWarnings("deprecation") // Legacy window flags are required on Android 10.
    private void configureSystemBars() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.setDecorFitsSystemWindows(false);
            } else {
                window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
            }
            WindowManager.LayoutParams attributes = window.getAttributes();
            attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(attributes);
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
        }
        window.setStatusBarContrastEnforced(false);
        window.setNavigationBarContrastEnforced(false);
    }

    @SuppressWarnings("deprecation") // Stable insets provide the Android 10 system-bar sizes.
    private WindowInsets applyWindowInsets(WindowInsets insets) {
        Insets previous = safeInsets;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            int system = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
            safeInsets = insets.getInsets(system);
            fullInsets = insets.getInsets(system | WindowInsets.Type.ime());
            keyboardBottom = insets.getInsets(WindowInsets.Type.ime()).bottom;
        } else {
            safeInsets = insets.getStableInsets();
            DisplayCutout cutout = insets.getDisplayCutout();
            if (cutout != null) {
                safeInsets = Insets.max(safeInsets, Insets.of(cutout.getSafeInsetLeft(),
                        cutout.getSafeInsetTop(), cutout.getSafeInsetRight(), cutout.getSafeInsetBottom()));
            }
            fullInsets = Insets.max(safeInsets, insets.getSystemWindowInsets());
            keyboardBottom = fullInsets.bottom > safeInsets.bottom ? fullInsets.bottom : 0;
        }
        updateScreenPadding();
        if (!previous.equals(safeInsets)) sendHomeInsets();
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? WindowInsets.CONSUMED
                : insets.consumeSystemWindowInsets().consumeStableInsets().consumeDisplayCutout();
    }

    private void updateScreenPadding() {
        if (homeBehindBars) screen.setPadding(0, 0, 0, keyboardBottom);
        else screen.setPadding(fullInsets.left, fullInsets.top, fullInsets.right, fullInsets.bottom);
    }

    private void sendHomeInsets() {
        if (homeLayout == null) return;
        float density = getResources().getDisplayMetrics().density;
        homeLayout.postMessage(new WebMessage((safeInsets.top / density) + "," + (safeInsets.right / density)
                + "," + (safeInsets.bottom / density) + "," + (safeInsets.left / density)));
    }

    private void closeHomeLayout() {
        if (homeLayout != null) {
            homeLayout.close();
            homeLayout = null;
        }
        homeBehindBars = false;
        updateScreenPadding();
    }

    private void connectHomeLayout(WebView view) {
        closeHomeLayout();
        WebMessagePort[] ports = view.createWebMessageChannel();
        homeLayout = ports[0];
        homeLayout.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort port, WebMessage message) {
                if (port != homeLayout) return;
                String mode = message.getData();
                if (!"home".equals(mode) && !"screen".equals(mode)) return;
                homeBehindBars = "home".equals(mode);
                updateScreenPadding();
            }
        });
        view.postWebMessage(new WebMessage("ficodutch:home-layout", new WebMessagePort[]{ports[1]}), GAME_ORIGIN);
        sendHomeInsets();
    }

    private void goBackInGame() {
        WebView current = browser;
        if (current == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsets insets = current.getRootWindowInsets();
            WindowInsetsController controller = current.getWindowInsetsController();
            if (insets != null && controller != null && insets.isVisible(WindowInsets.Type.ime())) {
                controller.hide(WindowInsets.Type.ime());
                return;
            }
        }
        current.evaluateJavascript("""
                (() => {
                  const dialog = document.querySelector('dialog[open]');
                  if (dialog) {
                    if (typeof dialog.requestClose === 'function') dialog.requestClose();
                    else dialog.close();
                    return true;
                  }
                  return !window.dispatchEvent(new Event('ficodutch:back', {cancelable: true}));
                })()
                """, handled -> {
            if (current != browser || "true".equals(handled)) return;
            if (current.canGoBack()) current.goBack();
            else if (isGameUrl(Uri.parse(current.getUrl() == null ? "" : current.getUrl()))
                    && !GAME_URL.equals(current.getUrl())) current.loadUrl(GAME_URL);
        });
    }

    @Override
    @SuppressLint("GestureBackNavigation") // Pre-Android 13 fallback; newer releases use the dispatcher.
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBackInGame();
    }

    private void loadGame() {
        if (browser == null) {
            try {
                browser = createBrowser();
            } catch (RuntimeException unavailableWebView) {
                showError(R.string.display_error);
                return;
            }
            browserContainer.addView(browser, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        }

        browser.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        loadError.setVisibility(View.GONE);
        loading.setVisibility(View.VISIBLE);
        browser.loadUrl(GAME_URL);
    }

    @SuppressLint("SetJavaScriptEnabled") // The interactive game runs on the allowlisted HTTPS origin.
    private WebView createBrowser() {
        WebView webView = new WebView(this);
        webView.setBackgroundColor(getColor(R.color.table_green));
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams options) {
                String page = view.getUrl();
                if (page == null || !isGameUrl(Uri.parse(page)) || !"/compte".equals(Uri.parse(page).getPath())
                        || options.getMode() != FileChooserParams.MODE_OPEN || options.isCaptureEnabled()) return false;
                finishPhotoSelection(null);
                photoSelection = callback;
                if (!showPhotoPicker()) {
                    finishPhotoSelection(null);
                    Toast.makeText(MainActivity.this, R.string.photo_picker_unavailable, Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
        webView.setWebViewClient(new GameClient());
        return webView;
    }

    @SuppressWarnings("deprecation")
    private boolean showPhotoPicker() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                startActivityForResult(new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*"), PICK_AVATAR);
                return true;
            } catch (ActivityNotFoundException unavailable) {
                // Fall back to the system document picker.
            }
        }
        try {
            startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"), PICK_AVATAR);
            return true;
        } catch (ActivityNotFoundException unavailable) {
            return false;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_AVATAR) return;
        Uri[] photos = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        Uri uri = photos != null && photos.length == 1 ? photos[0] : null;
        boolean valid = uri != null && isReadablePhoto(uri);
        finishPhotoSelection(valid ? photos : null);
        if (resultCode == RESULT_OK && !valid) {
            Toast.makeText(this, R.string.photo_picker_unreadable, Toast.LENGTH_SHORT).show();
        }
    }

    private boolean isReadablePhoto(Uri uri) {
        if (!"content".equals(uri.getScheme()) ||
                checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    != PackageManager.PERMISSION_GRANTED) return false;
        try {
            String type = getContentResolver().getType(uri);
            return type != null && type.startsWith("image/");
        } catch (SecurityException unavailable) {
            return false;
        }
    }

    private void finishPhotoSelection(Uri[] result) {
        ValueCallback<Uri[]> callback = photoSelection;
        photoSelection = null;
        if (callback != null) callback.onReceiveValue(result);
    }

    private void showError(int message) {
        closeHomeLayout();
        loading.setVisibility(View.GONE);
        if (browser != null) {
            browser.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        }
        errorMessage.setText(message);
        loadError.setVisibility(View.VISIBLE);
    }

    @Override
    protected void onResume() {
        super.onResume();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        foreground = true;
        if (browser != null) browser.onResume();
        sendAudioVisibility();
        sendNetworkState();
    }

    @Override
    protected void onPause() {
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        foreground = false;
        sendAudioVisibility();
        if (browser != null) browser.onPause();
        super.onPause();
    }

    private void sendNetworkState() {
        if (connectivity == null) return;
        Network network = connectivity.getActiveNetwork();
        NetworkCapabilities active = network == null ? null : connectivity.getNetworkCapabilities(network);
        sendNetworkState(active != null && active.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED));
    }

    private void sendNetworkState(boolean online) {
        if (browser == null || browser.getUrl() == null || !isGameUrl(Uri.parse(browser.getUrl()))) return;
        browser.evaluateJavascript("window.noknokDutchNativeOnline=" + online
                + ";window.dispatchEvent(new CustomEvent('ficodutch:native-network', {detail:" + online + "}))", null);
    }

    private void sendAudioVisibility() {
        if (browser == null) return;
        String page = browser.getUrl();
        if (page == null || !isGameUrl(Uri.parse(page))) return;
        browser.postWebMessage(new WebMessage(foreground ? "ficodutch:foreground" : "ficodutch:background"), GAME_ORIGIN);
    }

    private void destroyBrowser() {
        closeHomeLayout();
        finishPhotoSelection(null);
        if (browser != null) {
            browserContainer.removeView(browser);
            browser.destroy();
            browser = null;
        }
    }

    @Override
    protected void onDestroy() {
        if (connectivity != null) connectivity.unregisterNetworkCallback(connection);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        destroyBrowser();
        super.onDestroy();
    }

    private static boolean isGameUrl(Uri url) {
        return "https".equalsIgnoreCase(url.getScheme())
                && GAME_HOST.equalsIgnoreCase(url.getHost())
                && url.getUserInfo() == null
                && (url.getPort() == -1 || url.getPort() == 443);
    }

    private final class GameClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String path = url.getPath();
            if (!isGameUrl(url) || path == null || !path.startsWith(OFFLINE_PREFIX) ||
                    !"GET".equals(request.getMethod())) return null;
            String file = path.substring(OFFLINE_PREFIX.length());
            if (file.isEmpty()) file = "index.html";
            if (!file.matches("(?:[\\w-]+/)*[\\w.-]+\\.[\\w]+")) return null;
            String type = switch (file.substring(file.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT)) {
                case "html" -> "text/html";
                case "js" -> "text/javascript";
                case "css" -> "text/css";
                case "txt" -> "text/plain";
                case "png" -> "image/png";
                case "webp" -> "image/webp";
                case "svg" -> "image/svg+xml";
                case "mp3" -> "audio/mpeg";
                case "webm" -> "audio/webm";
                default -> "application/octet-stream";
            };
            try {
                return new WebResourceResponse(type, StandardCharsets.UTF_8.name(), getAssets().open("offline/" + file));
            } catch (IOException missingAsset) {
                return null;
            }
        }

        private boolean fallbackToOffline(WebView view, WebResourceRequest request) {
            String path = request.getUrl().getPath();
            if (view != browser || !isGameUrl(request.getUrl()) || path == null || path.startsWith(OFFLINE_PREFIX)) return false;
            view.loadUrl(GAME_ORIGIN + OFFLINE_PREFIX);
            return true;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return request.isForMainFrame() && !isGameUrl(request.getUrl());
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (view == browser) closeHomeLayout();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            loading.setVisibility(View.GONE);
            if (view == browser && loadError.getVisibility() != View.VISIBLE && isGameUrl(Uri.parse(url))) {
                connectHomeLayout(view);
                sendAudioVisibility();
                sendNetworkState();
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && !fallbackToOffline(view, request)) showError(R.string.network_error);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && (response.getStatusCode() < 500 || !fallbackToOffline(view, request))) {
                showError(R.string.server_error);
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == browser) {
                destroyBrowser();
                showError(R.string.display_error);
            }
            return true;
        }
    }
}
