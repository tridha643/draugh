export const IMAGE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";
export const IMAGE_MAX_PX = 480;
const VIDEO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};
const SUPPORTED_VIDEO_MIMES = new Set(Object.values(VIDEO_MIME_BY_EXT));

export function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

export async function imageSize(file: Blob): Promise<{ w: number; h: number }> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = { w: bitmap.width, h: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { w: IMAGE_MAX_PX, h: 320 };
  }
}

export function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((file) => file.type.startsWith("image/"));
}

export function videoMimeFor(file: File): string | null {
  const direct = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (SUPPORTED_VIDEO_MIMES.has(direct)) return direct;
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return VIDEO_MIME_BY_EXT[extension] ?? null;
}

export function videoFiles(
  list: FileList | null | undefined,
): { file: File; mimeType: string }[] {
  return [...(list ?? [])].flatMap((file) => {
    const mimeType = videoMimeFor(file);
    return mimeType ? [{ file, mimeType }] : [];
  });
}
