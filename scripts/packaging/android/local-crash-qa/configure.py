"""Apply the offline QA launcher and collector only to the dedicated business test host."""
from pathlib import Path
import shutil
import sys
import xml.etree.ElementTree as ET

project = Path(sys.argv[1])
module = project / "app"
package = "com.nuwax.qa.localcrash"
if f'applicationId "{package}"' not in (module / "build.gradle").read_text():
    raise SystemExit("独立验证包名不匹配")

android = "{http://schemas.android.com/apk/res/android}"
tools = "{http://schemas.android.com/tools}"
ET.register_namespace("android", android[1:-1])
ET.register_namespace("tools", tools[1:-1])
manifest = module / "src/main/AndroidManifest.xml"
tree = ET.parse(manifest)
root = tree.getroot()
app = root.find("application")
app.set(android + "name", package + ".LocalCrashApplication")
app.set(tools + "replace", app.get(tools + "replace", "android:allowBackup") + ",android:name")
ET.SubElement(root, "uses-permission", {
    android + "name": "android.permission.INTERNET", tools + "node": "remove",
})
viewer = ET.SubElement(app, "activity", {
    android + "name": package + ".CrashReportsActivity", android + "exported": "true",
    android + "label": "Nuwax 验证日志",
})
launcher = ET.SubElement(viewer, "intent-filter")
ET.SubElement(launcher, "action", {android + "name": "android.intent.action.MAIN"})
ET.SubElement(launcher, "category", {android + "name": "android.intent.category.LAUNCHER"})
tree.write(manifest, encoding="utf-8", xml_declaration=True)
destination = module / "src/main/java" / package.replace(".", "/")
qa = Path(__file__).resolve().parent
shared = qa / "cloud-plugin/utssdk/app-android/src/com/nuwax/qa/localcrash"
for source in [*qa.glob("*.kt"), shared / "LocalCrashReports.kt", shared / "CrashLogViewerActivity.kt"]:
    shutil.copy2(source, destination / source.name)
