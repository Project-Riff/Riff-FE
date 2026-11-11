import fs from "fs";
import path from "path";
import { Readable } from "stream";

/**
 * 운영 모드(next start)에서 /ryff-jobs/* 결과물 서빙.
 *
 * Next.js는 빌드할 때 public/에 있던 파일만 서빙하므로, 서버가 켜진 뒤 만들어진
 * 영상·썸네일은 404가 난다. next.config의 rewrite가 그런 요청을 여기로 보낸다.
 * (개발 모드에서는 public/에서 바로 나가므로 여기까지 오지 않는다)
 */

const ROOT = path.join(process.cwd(), "public", "ryff-jobs");

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".srt": "text/plain; charset=utf-8",
  ".json": "application/json",
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path: parts } = await params;
  const filePath = path.resolve(ROOT, ...parts);

  if (!filePath.startsWith(ROOT + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return new Response("not found", { status: 404 });
  }

  const size = fs.statSync(filePath).size;
  const type = TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const range = request.headers.get("range")?.match(/bytes=(\d*)-(\d*)/);

  // 영상 탐색(seek)과 iOS 재생을 위해 Range 요청을 지원한다.
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    const stream = Readable.toWeb(fs.createReadStream(filePath, { start, end })) as ReadableStream;
    return new Response(stream, {
      status: 206,
      headers: {
        "Content-Type": type,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
      },
    });
  }

  const stream = Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream;
  return new Response(stream, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-cache",
    },
  });
}
