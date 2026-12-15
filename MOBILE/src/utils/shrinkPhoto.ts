import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

const MAX_EDGE_PX = 1600;
const JPEG_QUALITY = 0.7;

/**
 * Thu nhỏ ảnh chụp trước khi up: cạnh dài tối đa 1600px, JPEG nén 0.7 (thường còn khoảng 300-500 KB).
 * Ảnh gốc 2-5 MB up rất lâu khi mạng yếu và có thể vượt giới hạn 5 MB của BE.
 * Thu nhỏ lỗi thì dùng ảnh gốc, không chặn khách.
 */
export async function shrinkPhoto(uri: string, width?: number, height?: number): Promise<string> {
  try {
    const context = ImageManipulator.manipulate(uri);
    if (width && height && Math.max(width, height) > MAX_EDGE_PX) {
      // Truyền đủ cả 2 cạnh: bản web của thư viện tính sai khi 1 cạnh là null.
      const scale = MAX_EDGE_PX / Math.max(width, height);
      context.resize({ width: Math.round(width * scale), height: Math.round(height * scale) });
    }
    const rendered = await context.renderAsync();
    const result = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY });
    return result.uri;
  } catch (error) {
    console.warn('Could not shrink photo, uploading original:', error);
    return uri;
  }
}
