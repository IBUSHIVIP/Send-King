package com.sendking.app;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {

    private static final String PERM_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";
    private static final int REQUEST_LOCAL_NETWORK = 53321;

    private WifiManager.MulticastLock multicastLock;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        acquireMulticastLock();
        registerUpdateBridge();
        ensureLocalNetworkPermission();
    }

    @Override
    public void onResume() {
        super.onResume();
        // 用户从系统设置授权后返回时，通知界面重新绘制空圈提示
        notifyWebPermissionChanged();
    }

    /**
     * 内嵌的 Node 运行时通过 UDP 广播发现圈内设备；Android 默认会过滤组播/广播包，
     * 持有 MulticastLock 后才能稳定收到。失败时忽略（内嵌核心还有单播扫描兜底）。
     */
    private void acquireMulticastLock() {
        try {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                multicastLock = wifi.createMulticastLock("sendking-lan");
                multicastLock.setReferenceCounted(false);
                multicastLock.acquire();
            }
        } catch (Exception ignored) {
            // 没有 Wi-Fi 权限或设备无 Wi-Fi 时忽略
        }
    }

    /**
     * Android 17（API 37）起，以 SDK 37 为目标平台的应用默认被禁止访问本地网络：
     * UDP 广播 / 单播收发、局域网 TCP 连接都会失败（EPERM），只有 127.0.0.1 回环不受影响。
     * 这会导致 App 界面能打开，但完全发现不了同一 Wi-Fi 下的其他设备。
     * 必须声明并动态申请 ACCESS_LOCAL_NETWORK 运行时权限。
     */
    private boolean hasLocalNetworkPermission() {
        if (Build.VERSION.SDK_INT < 37) return true;
        try {
            return checkSelfPermission(PERM_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception ignored) {
            return true;
        }
    }

    private void ensureLocalNetworkPermission() {
        if (hasLocalNetworkPermission()) return;
        try {
            requestPermissions(new String[] { PERM_LOCAL_NETWORK }, REQUEST_LOCAL_NETWORK);
        } catch (Exception ignored) {
            // 请求失败时界面仍会显示授权引导按钮，用户可再次触发
        }
    }

    private void openAppSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception ignored) {
            // ignore
        }
    }

    private void notifyWebPermissionChanged() {
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.evaluateJavascript("window.dispatchEvent(new Event('sk-local-network'))", null);
            }
        } catch (Exception ignored) {
            // 页面尚未就绪时忽略
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_LOCAL_NETWORK) {
            notifyWebPermissionChanged();
        }
    }

    /**
     * 把应用内更新下载好的 APK 交给系统安装程序覆盖安装，并提供本地网络权限的查询 / 授权入口。
     * 界面页面运行在 http://127.0.0.1:45871（本地 Node 服务），无法直接使用 Capacitor 插件，
     * 因此在 WebView 上注册一个最小化的 JavaScript 接口。
     */
    private void registerUpdateBridge() {
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.addJavascriptInterface(new UpdateBridge(), "SendKingAndroid");
            }
        } catch (Exception ignored) {
            // WebView 不可用时忽略，应用内更新会提示无法安装
        }
    }

    public class UpdateBridge {

        @JavascriptInterface
        public String installApk() {
            try {
                // 与 src/mobile/node/index.js 中 UpdateManager 的 updateDir / 文件名保持一致
                File apk = new File(getFilesDir(), "updates/send-king-update.apk");
                if (!apk.exists() || apk.length() == 0) return "missing";

                if (!getPackageManager().canRequestPackageInstalls()) {
                    runOnUiThread(() -> {
                        try {
                            Intent settings = new Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getPackageName())
                            );
                            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(settings);
                        } catch (Exception ignored) {
                            // 无法打开设置页时由界面提示用户手动授权
                        }
                    });
                    return "permission";
                }

                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", apk);
                runOnUiThread(() -> {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(uri, "application/vnd.android.package-archive");
                        intent.setClipData(ClipData.newRawUri("apk", uri));
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Exception ignored) {
                        // 系统安装程序不可用时忽略
                    }
                });
                return "started";
            } catch (Exception e) {
                return "error";
            }
        }

        @JavascriptInterface
        public String localNetworkStatus() {
            return hasLocalNetworkPermission() ? "granted" : "denied";
        }

        @JavascriptInterface
        public void requestLocalNetwork() {
            runOnUiThread(() -> {
                if (hasLocalNetworkPermission() || Build.VERSION.SDK_INT < 37) return;
                try {
                    if (shouldShowRequestPermissionRationale(PERM_LOCAL_NETWORK)) {
                        requestPermissions(new String[] { PERM_LOCAL_NETWORK }, REQUEST_LOCAL_NETWORK);
                    } else {
                        // 用户已拒绝且系统不再弹窗时，直接打开本应用的权限设置页
                        openAppSettings();
                    }
                } catch (Exception ignored) {
                    openAppSettings();
                }
            });
        }
    }

    @Override
    public void onDestroy() {
        try {
            if (multicastLock != null && multicastLock.isHeld()) {
                multicastLock.release();
            }
        } catch (Exception ignored) {
            // ignore
        }
        super.onDestroy();
    }
}