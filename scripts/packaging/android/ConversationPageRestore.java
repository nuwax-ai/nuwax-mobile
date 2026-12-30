package com.nuwax.app;

import android.app.Activity;
import android.app.Application;
import android.os.Build;
import android.os.Bundle;
import android.view.View;

import com.nuwax.pullaction.PullActionRegistry;

import io.dcloud.uniapp.UniAppActivity;
import io.dcloud.uniapp.appframe.IAppDelegate;
import io.dcloud.uniapp.appframe.IUniNativePage;
import io.dcloud.uniapp.appframe.UniAppManager;
import io.dcloud.uniapp.appframe.constant.IntentConst;
import io.dcloud.uniapp.runtime.UniPageRestartEvent;

import java.util.WeakHashMap;

/** Android 离线 SDK 5.34 同进程恢复。只复用仍由当前应用持有的单个消息根页。 */
final class ConversationPageRestore implements Application.ActivityLifecycleCallbacks {
    private static boolean installed;
    private final WeakHashMap<Activity, IUniNativePage> pending = new WeakHashMap<>();

    static void install(Application app) {
        if (installed || Build.VERSION.SDK_INT < 29) return;
        app.registerActivityLifecycleCallbacks(new ConversationPageRestore());
        installed = true;
    }

    @Override public void onActivityCreated(Activity activity, Bundle state) {
        if (!(activity instanceof UniAppActivity) || state == null) return;
        IntentConst keys = IntentConst.INSTANCE;
        if (!state.getBoolean(keys.getPAGE_HAS_SAVED_INSTANCE_STATE())) return;
        String appId = state.getString(keys.getAPPID());
        String id = state.getString(keys.getPAGE_ID());
        if (appId == null || id == null || id.isEmpty()) return;
        IAppDelegate app = UniAppManager.INSTANCE.findApp(appId);
        if (app == null) return;
        IUniNativePage page = app.findPageAllById(id);
        if (page == null || page.getPageActivity() == null ||
                !page.getPageActivity().isDestroyed() || page.getPageActivity().isFinishing() ||
                page.getPageActivity().getTaskId() != activity.getTaskId()) return;
        String url = page.getPageUrl();
        if (url == null || !(url.equals("/pages/tab-shell/tab-shell") ||
                url.startsWith("/pages/tab-shell/tab-shell?"))) return;
        View content = page.getContainerView();
        if (content == null || content.isAttachedToWindow() ||
                !PullActionRegistry.hasConversationList(content)) return;
        if (io.dcloud.uniapp.framework.IndexKt.getPages().size() != 1 ||
                io.dcloud.uniapp.framework.IndexKt.getPages().get(0).get$nativePage() != page) return;

        // 保留 SDK 的恢复标志和宿主初始化（含沉浸式布局）。5.34 在 super.onCreate
        // 返回后查找 PAGE_ID，若命中则触发 onRestart → 新建根页。将本次绑定推迟到
        // onActivityPostCreated，首帧前让 SDK loadPage 直接接回原视图。
        String deferred = "nuwax:restore:" + id;
        if (app.findPageAllById(deferred) != null) return;
        pending.put(activity, page);
        state.putString(keys.getPAGE_ID(), deferred);
    }

    @Override public void onActivityPostCreated(Activity activity, Bundle state) {
        IUniNativePage page = pending.remove(activity);
        if (page == null) return;
        UniAppActivity host = (UniAppActivity) activity;
        host.getIntent().putExtra(IntentConst.INSTANCE.getPAGE_ID(), page.getPageId());
        try {
            host.loadPage(page);
        } catch (RuntimeException failure) {
            // 视图已失效时走 SDK 原有的重建路径，不留下空宿主。
            page.setPageActivity(null);
            page.dispatchPageEvent("onRestart", new UniPageRestartEvent("onRestart", page));
        }
    }

    @Override public void onActivityDestroyed(Activity activity) { pending.remove(activity); }
    @Override public void onActivityStarted(Activity activity) {}
    @Override public void onActivityResumed(Activity activity) {}
    @Override public void onActivityPaused(Activity activity) {}
    @Override public void onActivityStopped(Activity activity) {}
    @Override public void onActivitySaveInstanceState(Activity activity, Bundle state) {}
}
