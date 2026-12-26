package com.sendking.app;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.wifi.WifiInfo;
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
import java.io.FileOutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;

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
        // 先把系统识别到的真实 Wi-Fi / 以太网 IPv4 写入应用私有目录，供 Node 端发现逻辑兜底读取
        writeAndroidNetworkInfo();
        // 同时写入系统真实设备名（设置里的设备名称优先，读不到时回退到厂商 + 型号）
        writeAndroidDeviceInfo();
        ensureLocalNetworkPermission();
    }

    @Override
    public void onResume() {
        super.onResume();
        writeAndroidNetworkInfo();
        writeAndroidDeviceInfo();
        // 用户从系统设置授权后返回时，通知界面重新绘制空圈提示
        notifyWebPermissionChanged();
    }

    /**
     * 把 Android 系统层面识别到的非虚拟 IPv4 网卡（wlan0 / eth0 等）写成 JSON 文件。
     * 某些 nodejs-mobile 构建里 os.networkInterfaces() 返回不完整甚至为空，
     * 会导致无法计算子网广播地址；Node 端 util.js 会读取 this file 作为物理网卡信息的可靠来源。
     */
    private void writeAndroidNetworkInfo() {
        try {
            List<String> items = new ArrayList<>();
            String transport = activeTransport();
            String ssid = currentWifiSsid();
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface ni = ifaces.nextElement();
                try {
                    if (!ni.isUp() || ni.isLoopback()) continue;
                    String name = ni.getName() == null ? "" : ni.getName();
                    // 跳过蜂窝、VPN / TUN、虚拟桥接等网卡，只保留 Wi-Fi / 以太网
                    if (name.matches("^(tun|ppp|wg|rmnet|ccmni|dummy|p2p|sit|ip6|clat|ifb|v4-|docker|br-|veth|swif).*")) continue;
                    if (ni.isVirtual()) continue;
                    for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                        if (ia == null) continue;
                        InetAddress addr = ia.getAddress();
                        if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress() || addr.isLinkLocalAddress()) continue;
                        String ip = addr.getHostAddress();
                        if (ip == null || ip.startsWith("198.18.") || ip.startsWith("198.19.")) continue;
                        String netmask = prefixToNetmask(ia.getNetworkPrefixLength());
                        InetAddress bc = ia.getBroadcast();
                        String broadcast = bc != null ? bc.getHostAddress() : broadcastFor(ip, netmask);
                        items.add(
                            "{\"name\":\"" + jsonEscape(name) + "\",\"address\":\"" + jsonEscape(ip) +
                            "\",\"netmask\":\"" + netmask + "\",\"broadcast\":\"" + jsonEscape(broadcast) +
                            "\",\"ssid\":\"" + jsonEscape(ssid) + "\",\"transport\":\"" + jsonEscape(transport) + "\"}"
                        );
                    }
                } catch (Exception ignored) {
                    // 单个网卡读取失败时继续其它网卡
                }
            }
            File dir = getFilesDir();
            File tmp = new File(dir, "android-network.json.tmp");
            File outFile = new File(dir, "android-network.json");
            String json = "[" + String.join(",", items) + "]";
            FileOutputStream out = new FileOutputStream(tmp);
            try {
                out.write(json.getBytes("UTF-8"));
            } finally {
                out.close();
            }
            if (!tmp.renameTo(outFile)) {
                // 某些文件系统 rename 不能覆盖已有文件，先删除旧文件再重试
                if (outFile.exists()) outFile.delete();
                tmp.renameTo(outFile);
            }
        } catch (Exception ignored) {
            // 失败时 Node 端仍会回退到 os.networkInterfaces()
        }
    }

    /** 当前活动网络的传输类型（wifi / ethernet），用于 Send-圈左下角的局域网信息。 */
    private String activeTransport() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network network = cm.getActiveNetwork();
                NetworkCapabilities caps = network != null ? cm.getNetworkCapabilities(network) : null;
                if (caps != null) {
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return "wifi";
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return "ethernet";
                }
            }
        } catch (Exception ignored) {
            // 读取失败时 Node 端会按网卡名推断
        }
        return "";
    }

    /**
     * 尽力读取当前 Wi-Fi 名称。Android 10+ 未授予定位权限时系统会返回 <unknown ssid> 或抛异常，
     * 此时返回空字符串，界面只显示「Wi-Fi」，不额外申请敏感权限。
     */
    private String currentWifiSsid() {
        try {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                WifiInfo info = wifi.getConnectionInfo();
                String s = info != null ? info.getSSID() : null;
                if (s != null) {
                    s = s.trim();
                    if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
                        s = s.substring(1, s.length() - 1);
                    }
                    if (!s.isEmpty() && !s.startsWith("<") && !s.equals("0x")) return s;
                }
            }
        } catch (Exception ignored) {
            // 没有定位权限或读取失败时忽略
        }
        return "";
    }

    /**
     * 把系统真实设备名写入 files/device-info.json，供 Node 端首次启动和占位名迁移读取。
     * Android 8+ 的 Settings.Global.DEVICE_NAME 是用户在系统设置里看到的设备名称；
     * 部分 ROM 读取不到或为空时，回退到 Build.MANUFACTURER + Build.MODEL。
     */
    private void writeAndroidDeviceInfo() {
        try {
            String name = "";
            try {
                name = Settings.Global.getString(getContentResolver(), Settings.Global.DEVICE_NAME);
            } catch (Exception ignored) {
                // 某些 ROM 限制读取时回退到型号
            }
            name = cleanDeviceName(name);
            if (name.isEmpty() || isGenericDeviceName(name)) {
                String model = cleanDeviceName(Build.MODEL);
                String maker = cleanDeviceName(Build.MANUFACTURER);
                if (!model.isEmpty()) {
                    if (maker.isEmpty() || model.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT))) {
                        name = model;
                    } else {
                        name = maker + " " + model;
                    }
                }
            }
            if (name.isEmpty()) {
                name = cleanDeviceName(Build.MODEL);
            }
            if (name.isEmpty()) {
                name = "Android 手机";
            }
            File dir = getFilesDir();
            File tmp = new File(dir, "device-info.json.tmp");
            File outFile = new File(dir, "device-info.json");
            String json = "{\"name\":\"" + jsonEscape(name) + "\",\"platform\":\"android\"}";
            FileOutputStream out = new FileOutputStream(tmp);
            try {
                out.write(json.getBytes("UTF-8"));
            } finally {
                out.close();
            }
            if (!tmp.renameTo(outFile)) {
                if (outFile.exists()) outFile.delete();
                tmp.renameTo(outFile);
            }
        } catch (Exception ignored) {
            // 写入失败时 Node 端会回退到默认设备名
        }
    }

    private static String cleanDeviceName(String raw) {
        if (raw == null) return "";
        String s = raw.replaceAll("[\\p{Cntrl}<>:\"/\\\\|?*]", " ")
            .replaceAll("\\s+", " ")
            .trim();
        if (s.length() > 32) s = s.substring(0, 32).trim();
        return s;
    }

    private static boolean isGenericDeviceName(String raw) {
        String s = cleanDeviceName(raw).toLowerCase(Locale.ROOT);
        return s.isEmpty()
            || s.equals("我的手机")
            || s.equals("我的设备")
            || s.equals("未知设备")
            || s.equals("localhost")
            || s.equals("android")
            || s.equals("iphone")
            || s.equals("ipad");
    }

    private static String prefixToNetmask(int prefix) {
        int p = Math.max(0, Math.min(32, prefix));
        long mask = p == 0 ? 0L : (0xFFFFFFFFL << (32 - p)) & 0xFFFFFFFFL;
        return String.format(
            Locale.US,
            "%d.%d.%d.%d",
            (mask >>> 24) & 255,
            (mask >>> 16) & 255,
            (mask >>> 8) & 255,
            mask & 255
        );
    }

    private static String broadcastFor(String ip, String netmask) {
        try {
            String[] a = ip.split("\\.");
            String[] m = netmask.split("\\.");
            if (a.length != 4 || m.length != 4) return "255.255.255.255";
            int[] out = new int[4];
            for (int i = 0; i < 4; i++) {
                out[i] = (Integer.parseInt(a[i]) & Integer.parseInt(m[i])) | (~Integer.parseInt(m[i]) & 255);
            }
            return out[0] + "." + out[1] + "." + out[2] + "." + out[3];
        } catch (Exception ignored) {
            return "255.255.255.255";
        }
    }

    private static String jsonEscape(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\r", "\\r")
            .replace("\t", "\\t");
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