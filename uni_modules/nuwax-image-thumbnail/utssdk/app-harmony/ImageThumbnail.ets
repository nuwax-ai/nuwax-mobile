import { image } from "@kit.ImageKit";
import { fileIo } from "@kit.CoreFileKit";
import { BusinessError } from "@kit.BasicServicesKit";

const THUMBNAIL_PREFIX = "nuwax-im-thumb-";
let sequence = 0;
const failureStages = new Set<string>();

export async function writeThumbnailFile(local: string, cacheDirectory: string, maxEdge: number): Promise<string> {
  let input: fileIo.File | undefined;
  let output: fileIo.File | undefined;
  let source: image.ImageSource | undefined;
  let bitmap: image.PixelMap | undefined;
  let packer: image.ImagePacker | undefined;
  let destination = "";
  let stage = "open";
  try {
    input = await fileIo.open(local, fileIo.OpenMode.READ_ONLY);
    stage = "metadata";
    source = image.createImageSource(input.fd);
    const info = await source.getImageInfo();
    const edge = Math.max(info.size.width, info.size.height);
    if (edge <= 0) return "";
    if (edge <= maxEdge) return local;
    const scale = maxEdge / edge;
    stage = "decode";
    bitmap = await source.createPixelMap({
      desiredSize: {
        width: Math.max(1, Math.round(info.size.width * scale)),
        height: Math.max(1, Math.round(info.size.height * scale)),
      },
      desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
    });
    stage = "pack";
    destination = `${cacheDirectory}/${THUMBNAIL_PREFIX}${Date.now()}-${++sequence}.png`;
    output = await fileIo.open(destination, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE);
    packer = image.createImagePacker();
    await packer.packToFile(bitmap, output.fd, { format: "image/png", quality: 100 });
    return destination;
  } catch (error) {
    if (!failureStages.has(stage)) {
      failureStages.add(stage);
      console.warn(`[ChatThumbnail] stage=${stage} code=${(error as BusinessError).code}`);
    }
    if (output !== undefined) {
      await fileIo.close(output.fd).catch(() => {});
      output = undefined;
    }
    if (destination.length > 0) await fileIo.unlink(destination).catch(() => {});
    return "";
  } finally {
    if (output !== undefined) await fileIo.close(output.fd).catch(() => {});
    if (packer !== undefined) await packer.release().catch(() => {});
    if (bitmap !== undefined) await bitmap.release().catch(() => {});
    if (source !== undefined) await source.release().catch(() => {});
    if (input !== undefined) await fileIo.close(input.fd).catch(() => {});
  }
}

export function deleteThumbnailFile(path: string, cacheDirectory: string): void {
  if (path.startsWith(cacheDirectory + "/" + THUMBNAIL_PREFIX)) {
    fileIo.unlink(path).catch(() => {});
  }
}
