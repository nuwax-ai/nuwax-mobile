import { image } from "@kit.ImageKit";
import { fileIo } from "@kit.CoreFileKit";
import { util } from "@kit.ArkTS";

const MAX_EDGE = 2560;

export async function correctCameraPhoto(path: string, cacheDir: string): Promise<string> {
  let input: fileIo.File | undefined;
  let output: fileIo.File | undefined;
  let source: image.ImageSource | undefined;
  let bitmap: image.PixelMap | undefined;
  let packer: image.ImagePacker | undefined;
  let destination = "";
  let written = false;
  try {
    input = await fileIo.open(path, fileIo.OpenMode.READ_ONLY);
    source = image.createImageSource(input.fd);
    const orientation = await source.getImageProperty(image.PropertyKey.ORIENTATION).catch((): string => "Top-left");
    let angle = 0;
    let mirror = false;
    // 先水平镜像，再顺时针旋转。
    switch (orientation) {
      case "2": case "Top-right": mirror = true; break;
      case "3": case "Bottom-right": angle = 180; break;
      case "4": case "Bottom-left": mirror = true; angle = 180; break;
      case "5": case "Left-top": mirror = true; angle = 270; break;
      case "6": case "Right-top": angle = 90; break;
      case "7": case "Right-bottom": mirror = true; angle = 90; break;
      case "8": case "Left-bottom": angle = 270; break;
      default: break;
    }
    const info = await source.getImageInfo();
    const edge = Math.max(info.size.width, info.size.height);
    if (edge <= 0 || (angle === 0 && !mirror && edge <= MAX_EDGE)) return "";
    const scale = Math.min(1, MAX_EDGE / edge);
    bitmap = await source.createPixelMap({
      editable: true,
      desiredSize: {
        width: Math.max(1, Math.round(info.size.width * scale)),
        height: Math.max(1, Math.round(info.size.height * scale)),
      },
    });
    if (mirror) await bitmap.flip(true, false);
    if (angle !== 0) await bitmap.rotate(angle);

    destination = cacheDir + "/nuwax-camera-" + util.generateRandomUUID() + ".jpg";
    output = await fileIo.open(destination, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE);
    packer = image.createImagePacker();
    await packer.packToFile(bitmap, output.fd, { format: "image/jpeg", quality: 90 });
    written = true;
    return destination;
  } catch (_error) {
    return "";
  } finally {
    if (output !== undefined) await fileIo.close(output.fd).catch(() => {});
    if (!written && destination.length > 0) await fileIo.unlink(destination).catch(() => {});
    if (packer !== undefined) await packer.release().catch(() => {});
    if (bitmap !== undefined) await bitmap.release().catch(() => {});
    if (source !== undefined) await source.release().catch(() => {});
    if (input !== undefined) await fileIo.close(input.fd).catch(() => {});
  }
}
