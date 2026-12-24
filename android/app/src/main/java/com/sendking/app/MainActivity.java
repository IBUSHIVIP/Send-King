package com.sendking.app;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {

    private WifiManager.MulticastLock multicastLock;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        acquireMulticastLock();
        registerUpdateBridge();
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
     * 把应用内更新下载好的 APK 交给系统安装程序覆盖安装。
     * 界面页面运行在 http://127.0.0.1:45871（本地 Node 服务），无法直接使用 Capacitor 插件，
     * 因此在 WebView 上注册一个最小化的 JavaScript 接口，仅负责调起系统安装器。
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