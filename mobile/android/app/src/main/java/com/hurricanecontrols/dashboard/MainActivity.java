package com.hurricanecontrols.dashboard;

import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NtfyPlugin.class);          // the alert receiver's settings bridge (must precede super.onCreate)
        super.onCreate(savedInstanceState);
        // No visible scroll bars anywhere (the page also hides its own via CSS).
        WebView web = getBridge().getWebView();
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
    }
}
