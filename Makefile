# 本地离线自定义基座（仅出包，不安装/不唤起设备）
# 详见 docs/engineering/custom-base-distribution-s3.md
.PHONY: help base-env base-android base-ios-device base-ios-simulator base-all base-ship base-harmony base-publish base-promote base-fetch base-info base-list sdk-publish sdk-fetch meeting-rtc-fetch meeting-rtc-publish app-resource android-tester android-release ios-tester ios-cloud-release-prepare out-clean

ROOT := $(dir $(abspath $(lastword $(MAKEFILE_LIST))))
HX_CLI ?= /Applications/HBuilderX.app/Contents/MacOS/cli

help:
	@echo "自定义基座 · 只生成包 → unpackage/debug/"
	@echo "  make base-android         # android_debug.apk"
	@echo "  make base-ios-device       # iOS_debug.ipa（真机，先 make app-resource）"
	@echo "  make ios-tester            # 当前项目生成可独立安装的 iOS IPA"
	@echo "  make ios-cloud-release-prepare  # HBuilderX App Store 云打包签名前准备与校验"
	@echo "  make base-ios-simulator   # Pandora_simulator_debug.app（模拟器）"
	@echo "  make base-all             # 上述三份（仅出包，不生成资源、不上 S3）"
	@echo "  make base-ship            # 一键：appResource → 出包 → 上传 S3"
	@echo "  make base-env             # 打印路径"
	@echo "  make app-resource         # 生成本地打包App资源（HX CLI，iOS+Android，需 HX 已启动）"
	@echo "  make out-clean            # 清理 out/ 历史旧包与非活跃临时目录（保留 SDK/音频库缓存）"
	@echo "  make android-tester       # 发测试：appResource → Release APK（无 HX 调试）"
	@echo "  make android-release      # 正式上架：生产资源 → 正式签名 APK+AAB"
	@echo ""
	@echo "S3 分发（NUWAX_BASE_VERSION=基座版本，NUWAX_BASE_CHANNEL=通道）"
	@echo "  make base-publish         # 指定新基座版本并上传当前 unpackage/debug 产物"
	@echo "  make base-promote         # 将指定的已发布版本切换为通道当前版本"
	@echo "  make base-fetch           # 下载当前分支的基座"
	@echo "  make base-info            # 查看所选基座、SDK 和目录"
	@echo "  make base-list            # 列出 S3 上可下载的基座版本"
	@echo ""
	@echo "离线 SDK S3 分发（版本 = NUWAX_HX_VERSION；打包 sdk/+archives，不含 work）"
	@echo "  make sdk-publish          # 打包并上传离线 SDK"
	@echo "  make sdk-fetch            # 同步当前分支匹配的离线 SDK"
	@echo ""
	@echo "鸿蒙会议原生音频库 S3 分发（版本 = harmony-rtc.lock.json）"
	@echo "  make meeting-rtc-fetch    # 拉到 out/harmony-native-audio-rtc/（鸿蒙发行打包必需）"
	@echo "  make meeting-rtc-publish  # 维护者：上传已验证的库（NUWAX_HARMONY_RTC_VERSION=x.y.z）"
	@echo ""
	@echo "base-ship 开关：SKIP_APP_RESOURCE=1 / SKIP_PUBLISH=1 / TARGETS=android,…"
	@echo "android-tester 开关：SKIP_APP_RESOURCE=1 / DELIVER_NAME=xxx.apk"
	@echo "真机与模拟器是两套包，勿混用。"

base-env:
	@NUWAX_LOCAL_BASE_ENV_VERBOSE=1 bash -c 'source "$(ROOT)scripts/local-base-env.sh"'

base-android:
	@bash "$(ROOT)scripts/packaging/android/package_custom_base.sh"

# 发给测试同学：流程化打接近发行性能的完整 APK（非上架证书）
android-tester:
	@bash "$(ROOT)scripts/packaging/android/build_tester_release_apk.sh"

# 应用市场正式包：生产配置、正式证书、APK+AAB，并执行签名/版本验收
android-release:
	@bash "$(ROOT)scripts/packaging/android/build_store_release.sh"

base-ios-device:
	@bash "$(ROOT)scripts/packaging/ios/package-ios.sh"

ios-tester:
	@HX_CLI="$(HX_CLI)" bash "$(ROOT)scripts/packaging/ios/package-ios-tester.sh"

ios-cloud-release-prepare:
	@signing_home="$${NUWAX_SIGNING_HOME:-}"; if [ -z "$$signing_home" ]; then if [ -d "$(ROOT)local-signing" ]; then signing_home="$(ROOT)local-signing"; elif [ -d "$(ROOT).local-signing" ]; then signing_home="$(ROOT).local-signing"; else signing_home="$(ROOT)local-signing"; fi; fi; \
	signing_dir="$$signing_home/ios-app"; \
	python3 "$(ROOT)scripts/ios-broadcast/prepare_cloud.py" \
	  --app-store --bundle-id com.nuwax.app --app-group group.com.nuwax.app \
	  --appex "$${NUWAX_IOS_DISTRIBUTION_BROADCAST_APPEX:-$$signing_dir/AppStore/MeetingBroadcast.appex}" \
	  --host-profile "$${NUWAX_IOS_DISTRIBUTION_PROFILE:-$$signing_dir/NuwaxAppProfileDistribution.mobileprovision}" \
	  --extension-profile "$${NUWAX_IOS_DISTRIBUTION_BROADCAST_PROFILE:-$$signing_dir/NuwaxBroadcastDistribution.mobileprovision}" && \
	python3 "$(ROOT)scripts/ios-broadcast/check_package.py"

base-ios-simulator:
	@bash "$(ROOT)scripts/ios-esp/package_simulator_base.sh"

base-all:
	@TARGETS=all bash "$(ROOT)scripts/package-custom-bases.sh"

# 维护者一键：HX 生成本地打包资源 → 打三端基座 → 上传 S3
base-ship:
	@bash "$(ROOT)scripts/ship-custom-bases.sh"

# 兼容旧目标名 → 真机包
base-ios: base-ios-device

base-harmony:
	@echo "鸿蒙本地基座尚未实现。见 scripts/harmony-esp/README.md"
	@exit 1

base-publish:
	@bash "$(ROOT)scripts/publish-custom-base-s3.sh"

base-promote:
	@bash "$(ROOT)scripts/publish-custom-base-s3.sh" --promote-only

base-fetch:
	@bash "$(ROOT)scripts/fetch-custom-base-s3.sh"

base-info:
	@node "$(ROOT)scripts/resolve-package-profile.mjs" info
	@bash "$(ROOT)scripts/fetch-custom-base-s3.sh" --info

base-list:
	@bash "$(ROOT)scripts/fetch-custom-base-s3.sh" --list

sdk-publish:
	@bash "$(ROOT)scripts/publish-offline-sdk-s3.sh"

sdk-fetch:
	@bash "$(ROOT)scripts/fetch-offline-sdk-s3.sh"

meeting-rtc-fetch:
	@bash "$(ROOT)scripts/fetch-harmony-rtc-s3.sh"

meeting-rtc-publish:
	@bash "$(ROOT)scripts/publish-harmony-rtc-s3.sh"

# 生成本地打包 App 资源（iOS+Android；HX CLI，需 HBuilderX 已启动 + 项目已导入）
app-resource:
	@HX_CLI="$(HX_CLI)" bash "$(ROOT)scripts/hx-cli.sh" publish app --type appResource --project "$(ROOT:%/=%)"

out-clean:
	@node "$(ROOT)scripts/clean-out.mjs" --all-scratch
