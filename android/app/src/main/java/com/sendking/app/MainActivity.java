package com.sendking.app;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private WifiManager.MulticastLock multicastLock;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        acquireMulticastLock();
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

    @Override
    protected void onDestroy() {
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