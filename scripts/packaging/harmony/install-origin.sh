#!/usr/bin/env bash
# 在构建机当前用户会话下安装仅回环监听的下载源站，无需 sudo。
set -euo pipefail
umask 077
root="${NUWAX_CI_HOME:?请先加载鸿蒙构建环境}/distribution"
[[ "$root" == "$HOME/nuwax-mobile-ci/harmony/distribution" ]] || exit 1
name=com.nuwax.harmony-download
plist="$HOME/Library/LaunchAgents/$name.plist"
mkdir -p "$root/www" "$root/sites" "$HOME/Library/LaunchAgents"
cd "$root"
cat >httpd.conf <<CONF
ServerRoot "$root"
ServerName 127.0.0.1
Listen 127.0.0.1:18753
PidFile "$root/httpd.pid"
LoadModule mpm_event_module /usr/libexec/apache2/mod_mpm_event.so
LoadModule unixd_module /usr/libexec/apache2/mod_unixd.so
LoadModule authz_core_module /usr/libexec/apache2/mod_authz_core.so
LoadModule headers_module /usr/libexec/apache2/mod_headers.so
LoadModule mime_module /usr/libexec/apache2/mod_mime.so
LoadModule dir_module /usr/libexec/apache2/mod_dir.so
TypesConfig /etc/apache2/mime.types
ErrorLog "$root/httpd-error.log"
ServerTokens Prod
ServerSignature Off
DocumentRoot "$root/www"
<Directory />
    Require all denied
    AllowOverride None
    Options None
</Directory>
<Directory "$root/www">
    Require all granted
    Options FollowSymLinks
    DirectoryIndex index.html
    AddType application/json .json5
    AddType application/octet-stream .hap
    Header always set Cache-Control "no-store"
    Header always set X-Content-Type-Options "nosniff"
</Directory>
CONF
/usr/sbin/httpd -t -f "$root/httpd.conf"
cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>$name</string>
  <key>ProgramArguments</key><array>
    <string>/usr/sbin/httpd</string><string>-f</string><string>$root/httpd.conf</string>
    <string>-D</string><string>FOREGROUND</string>
  </array>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>$root/launch-error.log</string>
</dict></plist>
PLIST
plutil -lint "$plist"
domain="gui/$(id -u)"
if launchctl print "$domain/$name" >/dev/null 2>&1; then launchctl bootout "$domain/$name"; fi
launchctl bootstrap "$domain" "$plist"
for attempt in {1..10}; do
  if curl --noproxy '*' -s -o /dev/null http://127.0.0.1:18753/harmony/; then
    echo '鸿蒙下载源站已启动，仅监听 127.0.0.1:18753'
    exit 0
  fi
  sleep 1
done
echo "启动失败，请检查 $root/ 下的错误日志" >&2
exit 1
