import { geminiModel } from "./gemini-model";
import { execFile } from "child_process";
import fs from "fs";
import path from "path";
import { promisify } from "util";
import { GoogleGenAI, Type } from "@google/genai";
import { CONTENT_TYPES } from "@/lib/shortform-options";
import { groupItems, parseIso6709 } from "@/lib/batch-grouping";

const execFileAsync = promisify(execFile);

/**
 * 여러 가게 영상을 섞어 넣었을 때 "몇 개 가게인지, 어떤 영상이 어느 가게인지"를
 * 영상 내용을 보고 자동으로 나눈다.
 *
 * 1) 영상마다 장면 몇 장(작은 JPG)을 뽑는다
 * 2) 전부 한 번에 Gemini에 보여주고 간판·인테리어·메뉴·그릇·조명 등으로 같은 가게끼리 묶게 한다
 *    (촬영 시각·위치가 있으면 참고 정보로 같이 준다)
 * 3) 응답이 잘못되면 한 번 더 묻고, 그래도 안 되면 촬영 정보로 나눈다.
 *    촬영 정보도 없으면 멈추고 이유를 알린다. (전부 한 영상으로 합치면 엉뚱한 결과가 나오므로)
 */

export type ClipInfo = {
  index: number;
  path: string;
  name: string;
  durationSec: number;
  time?: number;
  lat?: number;
  lon?: number;
};

export type ClassifiedGroup = {
  videos: number[];
  placeName: string;
  contentType: string;
  summary: string;
};

export type ClassifyResult = {
  method: "ai" | "metadata" | "single";
  groups: ClassifiedGroup[];
  note?: string;
};

export async function probeClip(filePath: string, index: number, name: string): Promise<ClipInfo> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_format", filePath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const format = (JSON.parse(stdout) as { format?: { duration?: string; tags?: Record<string, string> } }).format;
  const tags = Object.fromEntries(Object.entries(format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v]));

  const location =
    parseIso6709(tags["com.apple.quicktime.location.iso6709"] ?? "") ?? parseIso6709(tags["location"] ?? "");
  const rawTime = tags["com.apple.quicktime.creationdate"] ?? tags["creation_time"];
  const time = rawTime ? Date.parse(rawTime.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) : NaN;

  return {
    index,
    path: filePath,
    name,
    durationSec: Number(format?.duration ?? 0),
    time: Number.isFinite(time) && time > Date.UTC(2005, 0, 1) ? time : undefined,
    ...(location ?? {}),
  };
}

/** 영상 길이를 고르게 나눈 지점에서 장면을 뽑는다. */
export async function extractFrames(clip: ClipInfo, outDir: string, count: number) {
  fs.mkdirSync(outDir, { recursive: true });
  const frames: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = Math.max(0, clip.durationSec * ((i + 0.5) / count));
    const out = path.join(outDir, `v${clip.index}_${i}.jpg`);
    try {
      await execFileAsync("ffmpeg", [
        "-v", "error", "-y", "-ss", at.toFixed(2), "-i", clip.path,
        "-frames:v", "1", "-vf", "scale=384:-2", "-q:v", "6", out,
      ]);
      if (fs.existsSync(out)) frames.push(out);
    } catch {
      // 일부 장면을 못 뽑아도 나머지로 판단한다.
    }
  }
  return frames;
}

/** Gemini 응답 검증: 모든 영상이 정확히 한 묶음에만 들어가야 한다. (순수 함수 — 테스트 대상) */
export function normalizeGroups(raw: unknown, videoCount: number): ClassifiedGroup[] | null {
  const groups = (raw as { groups?: unknown })?.groups;
  if (!Array.isArray(groups) || groups.length === 0) return null;

  const seen = new Set<number>();
  const contentIds = new Set<string>(CONTENT_TYPES.map((type) => type.id));
  const result: ClassifiedGroup[] = [];

  for (const group of groups) {
    const videos = Array.isArray(group?.videos)
      ? [...new Set<number>(group.videos.map(Number).filter((n: number) => Number.isInteger(n)))]
      : [];
    if (videos.length === 0) continue;
    for (const video of videos) {
      if (video < 1 || video > videoCount || seen.has(video)) return null;
      seen.add(video);
    }
    result.push({
      videos: videos.sort((a, b) => a - b),
      placeName: String(group.placeName ?? "").trim().slice(0, 40),
      contentType: contentIds.has(group.contentType) ? group.contentType : "restaurant",
      summary: String(group.summary ?? "").trim().slice(0, 120),
    });
  }

  return seen.size === videoCount ? result : null;
}

function describeClip(clip: ClipInfo, number: number) {
  const parts = [`영상 ${number}: 길이 ${clip.durationSec.toFixed(0)}초`];
  if (clip.time) parts.push(`촬영 ${new Date(clip.time).toLocaleString("ko-KR")}`);
  if (clip.lat !== undefined) parts.push(`위치 ${clip.lat.toFixed(4)},${clip.lon!.toFixed(4)}`);
  return parts.join(", ");
}

async function askGemini(clips: ClipInfo[], framesByClip: string[][], strictNote = "") {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
  const contents: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    {
      text: `여러 가게에서 찍은 짧은 영상 ${clips.length}개가 섞여 있습니다. 각 영상의 장면 사진을 보고 같은 가게(장소)에서 찍은 영상끼리 묶어주세요.

판단 기준: 간판·상호, 인테리어(벽, 조명, 테이블, 의자), 메뉴와 음식 종류, 그릇·식기·쟁반, 주방 모습, 바깥 풍경.
- 음식 클로즈업만 있는 영상도 그릇·테이블·조명이 같은 가게를 찾아 붙이세요.
- 확실히 다른 곳이면 따로 두세요. 억지로 합치지 마세요.
- 촬영 시각·위치 정보가 있으면 참고만 하세요 (비슷한 시간·위치면 같은 가게일 가능성이 높음).
- 모든 영상 번호는 정확히 한 묶음에만 들어가야 합니다.
- placeName: 간판 등에서 읽은 가게 이름. 모르면 "한식 고깃집"처럼 짧은 설명.
- contentType: ${CONTENT_TYPES.map((type) => `${type.id}(${type.label})`).join(", ")} 중 하나.
- summary: 어떤 곳이고 영상에 무엇이 나오는지 한 줄.
${strictNote}

영상 정보:
${clips.map((clip, i) => describeClip(clip, i + 1)).join("\n")}`,
    },
  ];

  clips.forEach((clip, i) => {
    contents.push({ text: `--- 영상 ${i + 1} 장면 ---` });
    for (const frame of framesByClip[i]) {
      contents.push({ inlineData: { mimeType: "image/jpeg", data: fs.readFileSync(frame).toString("base64") } });
    }
  });

  const response = await ai.models.generateContent({
    model: geminiModel(),
    contents,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          groups: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                videos: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                placeName: { type: Type.STRING },
                contentType: { type: Type.STRING },
                summary: { type: Type.STRING },
              },
              required: ["videos", "placeName", "contentType", "summary"],
            },
          },
        },
        required: ["groups"],
      },
    },
  });

  return JSON.parse(response.text || "{}");
}

export async function classifyClips(clips: ClipInfo[], workDir: string): Promise<ClassifyResult> {
  if (clips.length === 1) {
    return { method: "single", groups: [{ videos: [1], placeName: "", contentType: "restaurant", summary: "" }] };
  }

  let aiError = "";

  if (process.env.GEMINI_API_KEY) {
    // 영상이 많으면 장면 수를 줄여 요청 크기를 맞춘다.
    const perClip = clips.length <= 12 ? 4 : clips.length <= 24 ? 3 : 2;
    const framesByClip = await Promise.all(
      clips.map((clip) => extractFrames(clip, path.join(workDir, "frames"), perClip)),
    );

    for (const strict of ["", "\n주의: 이전 답에서 빠지거나 중복된 영상 번호가 있었습니다. 1부터 끝까지 모든 번호를 정확히 한 번씩 넣으세요."]) {
      try {
        const groups = normalizeGroups(await askGemini(clips, framesByClip, strict), clips.length);
        if (groups) return { method: "ai", groups };
      } catch (error) {
        console.error("[auto-classify] Gemini 분류 실패:", error);
        const message = error instanceof Error ? error.message : String(error);
        if (/prepayment credits are depleted|RESOURCE_EXHAUSTED|\b402\b/.test(message)) {
          aiError = "Gemini 크레딧이 모두 소진됐어요. AI Studio에서 충전한 뒤 [다시 분류]를 눌러주세요.";
          break; // 크레딧 문제는 다시 물어도 같다
        }
        if (/API key|PERMISSION_DENIED|\b403\b/.test(message)) {
          aiError = "Gemini API 키가 잘못됐거나 권한이 없어요.";
          break;
        }
        aiError = `AI 분류 실패: ${message.slice(0, 200)}`;
      }
    }
    aiError ||= "AI가 영상 번호를 올바르게 나누지 못했어요. [다시 분류]를 눌러주세요.";
  } else {
    aiError = "GEMINI_API_KEY가 없어 영상 내용으로 나눌 수 없어요.";
  }

  // AI 분류가 안 되면 촬영 위치·시간으로
  const byMeta = groupItems(clips.map((clip) => ({ key: String(clip.index + 1), time: clip.time, lat: clip.lat, lon: clip.lon })));
  if (byMeta.method !== "none") {
    const groups = byMeta.groups.map((keys) => keys.map(Number));
    if (byMeta.unassigned.length) groups.push(byMeta.unassigned.map(Number));
    return {
      method: "metadata",
      note: `AI 분류를 못 해서 촬영 위치·시간으로 나눴어요. (${aiError})`,
      groups: groups.map((videos) => ({ videos, placeName: "", contentType: "restaurant", summary: "" })),
    };
  }

  throw new ClassifyError(aiError);
}

/** 분류를 못 했을 때. 영상은 그대로 두고 다시 시도할 수 있다. */
export class ClassifyError extends Error {}
