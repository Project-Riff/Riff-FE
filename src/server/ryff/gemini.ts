import { geminiModel } from "./gemini-model";
import { GoogleGenAI } from "@google/genai";
import fs from "fs";
import path from "path";
import {
  AnalysisResult,
  AnalysisSegment,
  AnalysisShotType,
  SceneChunk,
  StoreInfo,
  SubtitleItem,
} from "./types";
import { ensureJobDirs } from "./local-paths";
import type { SourcePartRange } from "./ffmpeg";
import {
  formatAddressTitle,
  getAddressDisplay,
  getContentAddress,
  getContentType,
  isRestaurantContent,
} from "@/lib/shortform-options";

type GeminiFileLike = {
  name?: string;
  uri?: string;
  mimeType?: string;
  state?: string | { name?: string; toString?: () => string };
  error?: unknown;
  file?: {
    uri?: string;
    mimeType?: string;
  };
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRetryDelayMs(error: unknown) {
  if (!(error instanceof Error)) {
    return null;
  }

  const message = error.message || "";
  const retryMatch =
    message.match(/retry in\s+([\d.]+)s/i) ||
    message.match(/"retryDelay":"(\d+)s"/i);

  if (!retryMatch?.[1]) {
    return null;
  }

  const seconds = Number(retryMatch[1]);

  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  return Math.ceil(seconds * 1000);
}

function shouldRetryUnavailable(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message || "";
  return (
    /"status":"UNAVAILABLE"/i.test(message) ||
    /currently experiencing high demand/i.test(message) ||
    /status:\s*503/i.test(message)
  );
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  contents: Array<{
    role: "user";
    parts: Array<
      | {
        fileData: {
          fileUri: string;
          mimeType: string;
        };
      }
      | {
        text: string;
      }
    >;
  }>,
) {
  const unavailableBackoffMs = [15000, 30000, 60000];
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= unavailableBackoffMs.length; attempt += 1) {
    try {
      return await ai.models.generateContent({
        model: geminiModel(),
        contents,
      });
    } catch (error) {
      lastError = error;
      const retryDelayMs = getRetryDelayMs(error);

      if (retryDelayMs) {
        console.log(
          `[Gemini] quota 재시도 대기 ${(retryDelayMs / 1000).toFixed(1)}초`,
        );

        await sleep(retryDelayMs + 1000);
        continue;
      }

      if (shouldRetryUnavailable(error) && attempt < unavailableBackoffMs.length) {
        const fallbackDelayMs = unavailableBackoffMs[attempt];
        console.log(
          `[Gemini] 고부하 재시도 대기 ${(fallbackDelayMs / 1000).toFixed(1)}초 (${attempt + 1}/${unavailableBackoffMs.length})`,
        );

        await sleep(fallbackDelayMs);
        continue;
      }

      throw error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Gemini generateContent 재시도 실패");
}

const FINAL_SCRIPT_DURATION = 20;
const EARLY_INFO_DURATION = 9;
const MIN_SUBTITLE_CHUNKS = 5;
const MAX_SUBTITLE_TEXT_LENGTH = 24;

function loadPrompt(promptFileName: string, storeInfo?: StoreInfo) {
  const contentType = getContentType(storeInfo?.contentType);
  const isRestaurant = contentType.id === "restaurant";
  // 음식점·카페가 아니면 범용 프롬프트(<name>-general.txt)를 사용한다.
  const resolvedFileName = isRestaurant
    ? promptFileName
    : promptFileName.replace(/\.txt$/, "-general.txt");
  const filePath = path.join(process.cwd(), "src/prompts", resolvedFileName);
  const basePrompt = fs.readFileSync(filePath, "utf-8");
  const address = getContentAddress(storeInfo);

  if (isRestaurant) {
    const contextLines = [
      address ? `- 주소: ${address}` : "",
      storeInfo?.subtitle ? `- 부제 참고 문구: ${storeInfo.subtitle}` : "",
      storeInfo?.strengths ? `- 가게 특장점: ${storeInfo.strengths}` : "",
    ].filter(Boolean);

    if (contextLines.length === 0) {
      return basePrompt;
    }

    return `${basePrompt}

### 🏪 매장 정보 (입력 컨텍스트):

${contextLines.join("\n")}

[추가 규칙]
- 위 매장 정보를 적극 반영하세요.
- 주소와 가게 특장점을 우선적으로 반영하세요.
- 입력된 부제가 있으면 우선 참고하세요.
`;
  }

  const contextLines = [
    `- 영상 종류: ${contentType.label}`,
    `- 영상 종류 설명: ${contentType.hint}`,
    address ? `- 주소/장소: ${address}` : "",
    storeInfo?.subtitle ? `- 부제 참고 문구: ${storeInfo.subtitle}` : "",
    storeInfo?.strengths ? `- 강조할 점: ${storeInfo.strengths}` : "",
  ].filter(Boolean);

  return `${basePrompt}

### 📝 영상 정보 (입력 컨텍스트):

${contextLines.join("\n")}

[추가 규칙]
- 위 영상 종류와 설명을 기준으로 이 영상에서 무엇이 핵심 장면인지 판단하세요.
- 강조할 점이 입력되어 있으면 우선적으로 반영하세요.
- 입력된 부제가 있으면 우선 참고하세요.
`;
}

function buildSceneChunkPrompt(chunks: SceneChunk[], storeInfo?: StoreInfo) {
  if (chunks.length === 0) {
    return "";
  }

  if (!isRestaurantContent(storeInfo?.contentType)) {
    return buildSceneChunkPromptText(chunks)
      .replace(/food_hook/g, "hook")
      .replace(/food_detail/g, "detail");
  }

  return buildSceneChunkPromptText(chunks);
}

function buildSceneChunkPromptText(chunks: SceneChunk[]) {
  const lines = chunks.map(
    (chunk) =>
      `- ${chunk.id}: ${chunk.start.toFixed(1)}~${chunk.end.toFixed(1)} (${chunk.duration.toFixed(1)}초)`,
  );

  return `

### 🎞 안정 구간 목록 (scene chunks)

아래 구간들은 원본 영상에서 화면 전환이나 촬영 경계 기준으로 먼저 분리한 **상대적으로 안정적인 구간**입니다.

${lines.join("\n")}

[scene chunk 사용 규칙]
- location, interior, food_detail, ending 후보는 **가능하면 하나의 scene chunk 안에서** 시작하고 끝나도록 우선 선택하세요.
- 위 네 타입은 scene chunk를 **기본 기준선**으로 사용해 내부 전환이 적은 안정 구간을 먼저 찾으세요.
- 위 네 타입은 서로 다른 scene chunk를 무리하게 길게 이어 붙여 **한 클립 안에 여러 장면이 섞이는 후보**를 만들지 마세요.
- 다만 scene chunk 경계 근처에 더 좋은 후보가 있고, **같은 핵심 주제와 같은 촬영 흐름이 유지되며 화면 전환 느낌이 거의 없다면**, 그 후보는 예외적으로 사용할 수 있습니다.
- 즉 scene chunk는 **우선적으로 지켜야 하는 안전 기준**이지만, 더 강한 후보를 놓치지 않기 위해 절대적인 기계 규칙처럼만 사용하지는 마세요.
- **단, food_hook은 예외입니다.**
- food_hook은 원본 영상 전체에서 가장 강한 순간을 우선 찾아도 됩니다.
- food_hook은 scene chunk 경계 근처의 강한 순간을 써도 되지만, **클립 자체는 여전히 안정적이어야 하며 하나의 핵심 주제만 유지되어야 합니다.**
- 즉 food_hook은 chunk 경계를 참고는 하되, 가장 강한 훅 순간을 놓치지 않는 것을 우선하세요.
`;
}

function buildSourcePartsPrompt(parts: SourcePartRange[] = []) {
  if (parts.length <= 1) {
    return "";
  }

  const lines = parts.map(
    (part) =>
      `- 영상 ${part.index + 1}: ${part.start.toFixed(1)}~${part.end.toFixed(1)}`,
  );

  return `

### 🎬 여러 영상 합본

이 영상은 같은 주제로 따로 찍은 영상 ${parts.length}개를 이어 붙인 것입니다. 각 영상이 차지하는 구간은 아래와 같습니다.

${lines.join("\n")}

[합본 사용 규칙]
- 영상들이 붙어 있는 순서는 의미가 없습니다. 하나의 소재를 여러 각도에서 찍은 촬영본이라고 보고, 전체에서 가장 좋은 컷을 고르세요.
- 한 영상에서만 몰아서 고르지 말고, 영상마다 좋은 장면이 있으면 고르게 섞어 쓰세요.
- 컷 하나는 반드시 한 영상 구간 안에서 시작하고 끝나야 합니다. 위 경계를 넘는 컷은 만들지 마세요.
- 서로 다른 영상에 거의 같은 장면이 있으면 더 선명하고 안정적인 쪽 하나만 쓰세요.
`;
}

function fileStateToString(file: unknown) {
  const f = file as GeminiFileLike;

  if (!f?.state) return "STATE_UNSPECIFIED";
  if (typeof f.state === "string") return f.state;
  if (typeof f.state === "object" && typeof f.state.name === "string") {
    return f.state.name;
  }
  if (typeof f.state?.toString === "function") {
    return f.state.toString();
  }

  return String(f.state);
}

function getFileUri(file: GeminiFileLike) {
  return file.uri ?? file.file?.uri ?? null;
}

function getMimeType(file: GeminiFileLike) {
  return file.mimeType ?? file.file?.mimeType ?? "video/mp4";
}

async function waitUntilFileActive(
  ai: GoogleGenAI,
  fileName: string,
  timeoutMs = 10 * 60 * 1000,
  intervalMs = 5000,
) {
  const startedAt = Date.now();
  let lastState = "UNKNOWN";

  while (true) {
    const elapsed = Date.now() - startedAt;

    if (elapsed > timeoutMs) {
      throw new Error(
        `Gemini 파일 처리 타임아웃 (${timeoutMs / 1000}초), 마지막 상태=${lastState}`,
      );
    }

    const current = (await ai.files.get({ name: fileName })) as GeminiFileLike;
    const state = fileStateToString(current);
    lastState = state;

    console.log(
      `[Gemini] 파일 상태 확인: ${state} / 경과 ${(elapsed / 1000).toFixed(1)}초`,
    );

    if (state === "ACTIVE") {
      return current;
    }

    if (state === "FAILED") {
      throw new Error(
        `Gemini 파일 처리 실패: ${JSON.stringify({
          name: current.name,
          state,
          error: current.error,
          uri: getFileUri(current),
          mimeType: getMimeType(current),
        })}`,
      );
    }

    await sleep(intervalMs);
  }
}

function parseTimeRange(timeStr: string) {
  const clean = timeStr
    .replace(/\*\*/g, "")
    .replace(/초/g, "")
    .replace(/sec/gi, "")
    .trim();

  const parseTimeToken = (value: string) => {
    const token = value.trim();

    if (/^\d+(?:\.\d+)?$/.test(token)) {
      return Number(token);
    }

    const hourMinuteSecondMatch = token.match(
      /^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/,
    );

    if (hourMinuteSecondMatch) {
      const hours = Number(hourMinuteSecondMatch[1]);
      const minutes = Number(hourMinuteSecondMatch[2]);
      const seconds = Number(hourMinuteSecondMatch[3]);
      const fraction = hourMinuteSecondMatch[4]
        ? Number(`0.${hourMinuteSecondMatch[4]}`)
        : 0;

      return hours * 3600 + minutes * 60 + seconds + fraction;
    }

    const minuteSecondMatch = token.match(
      /^(\d+):(\d{1,2})(?:\.(\d+))?$/,
    );

    if (minuteSecondMatch) {
      const minutes = Number(minuteSecondMatch[1]);
      const seconds = Number(minuteSecondMatch[2]);
      const fraction = minuteSecondMatch[3]
        ? Number(`0.${minuteSecondMatch[3]}`)
        : 0;

      return minutes * 60 + seconds + fraction;
    }

    return Number.NaN;
  };

  const match = clean.match(
    /([\d:.]+)\s*[~\-–]\s*([\d:.]+)/,
  );

  if (!match) {
    throw new Error(`시간 범위 파싱 실패: ${timeStr}`);
  }

  const start = parseTimeToken(match[1]);
  const end = parseTimeToken(match[2]);

  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    throw new Error(`시간 토큰 파싱 실패: ${timeStr}`);
  }

  return {
    start,
    end,
  };
}

function cleanScript(value: string) {
  return value
    .replace(/\*\*/g, "")
    .replace(/^"+|"+$/g, "")
    .replace(/\[BGM\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function pickField(text: string, labels: string[]) {
  const lines = text.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();

    for (const label of labels) {
      const pattern = new RegExp(`^${label}\\s*[:：]\\s*(.+)$`, "i");
      const match = trimmed.match(pattern);

      if (match?.[1]) {
        return cleanScript(match[1]);
      }
    }
  }

  return "";
}

export function deriveRegionTitle(address?: string, addressDisplay?: string) {
  return formatAddressTitle(address, addressDisplay);
}

type ParsedCutRow = {
  start: number;
  end: number;
  shotType: AnalysisShotType;
  label: string;
  detailRole?: FoodDetailRole;
  hookStrength: number;
  visualClarity: number;
  shortformImpact: number;
};

type FoodDetailRole =
  | "action"
  | "display"
  | "serving"
  | "eating"
  | "closeup";

type CandidateSelectionLog = {
  start: number;
  end: number;
  shotType: AnalysisShotType;
  label: string;
  reason: string;
  reasonKo?: string;
  detailRole?: FoodDetailRole;
  baseScore?: number;
  diversityAdjustment?: number;
  totalScore?: number;
  comparedTo?: string[];
};

type CutParseIssue = {
  line: string;
  reason:
    | "missing_columns"
    | "time_parse_failed"
    | "invalid_range"
    | "invalid_type"
    | "type_remapped";
};

type CutSelectionResult = {
  candidates: ParsedCutRow[];
  selected: ParsedCutRow[];
  removed: CandidateSelectionLog[];
  parseIssues: CutParseIssue[];
  candidateDiagnostics: Array<{
    start: number;
    end: number;
    shotType: AnalysisShotType;
    label: string;
    detailRole?: FoodDetailRole;
    baseScore: number;
    isBridgeCandidate: boolean;
    hookStrength: number;
    visualClarity: number;
    shortformImpact: number;
  }>;
  selectionTrace: Array<{
    slot: string;
    start: number;
    end: number;
    shotType: AnalysisShotType;
    label: string;
    detailRole?: FoodDetailRole;
    baseScore: number;
    diversityAdjustment: number;
    totalScore: number;
    hookStrength: number;
    visualClarity: number;
    shortformImpact: number;
  }>;
  selectionMode: "normal" | "fallback";
};

const TARGET_SELECTED_TOTAL_DURATION = 22.2;
const LENGTH_RECOVERY_MARGIN = 2.4;
const MAX_EXTRA_RECOVERY_CUTS = 2;

const ALLOWED_SHOT_TYPES: AnalysisShotType[] = [
  "food_hook",
  "location",
  "interior",
  "food_detail",
  "ending",
];

function parseShotType(value: string): AnalysisShotType | null {
  const normalized = cleanScript(value).toLowerCase();
  // 범용 프롬프트는 hook/detail 이름을 사용한다.
  const alias = SHOT_TYPE_ALIASES[normalized];
  if (alias) return alias;
  return ALLOWED_SHOT_TYPES.find((type) => type === normalized) ?? null;
}

const SHOT_TYPE_ALIASES: Record<string, AnalysisShotType> = {
  hook: "food_hook",
  detail: "food_detail",
};

// Gemini가 정해진 5개 외의 타입(예: action_hook, match_action)을 지어내면
// 후보를 버리지 않고 이름에서 가장 가까운 타입으로 매핑한다.
function remapUnknownShotType(value: string): AnalysisShotType | null {
  const normalized = cleanScript(value).toLowerCase();
  if (!normalized || normalized === "-") return null;

  const tokens = normalized.split(/[^a-z0-9가-힣]+/).filter(Boolean);
  const has = (words: string[]) =>
    tokens.some((token) => words.some((word) => token.startsWith(word)));

  if (has(["hook", "intro", "opening", "훅", "도입"])) return "food_hook";
  if (has(["ending", "end", "outro", "closing", "finish", "cta", "마감", "엔딩"])) {
    return "ending";
  }
  if (has(["location", "exterior", "outside", "signage", "street", "entrance", "외관", "간판", "전경", "위치"])) {
    return "location";
  }
  if (has(["interior", "inside", "atmosphere", "mood", "space", "venue", "내부", "분위기", "인테리어", "공간"])) {
    return "interior";
  }

  return "food_detail";
}

function parseTenPointScore(
  value: string | undefined,
  fallback = 6,
  originalScale: 5 | 10 = 10,
) {
  const parsed = Number((value ?? "").trim());

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  if (originalScale === 5) {
    return Math.max(1, Math.min(10, Math.round(parsed * 2)));
  }

  return Math.max(1, Math.min(10, Math.round(parsed)));
}

function parseFoodDetailRole(value: string | undefined): FoodDetailRole | undefined {
  const normalized = cleanScript(value ?? "").toLowerCase();

  if (
    normalized === "action" ||
    normalized === "display" ||
    normalized === "serving" ||
    normalized === "eating" ||
    normalized === "closeup"
  ) {
    return normalized;
  }

  // 범용 프롬프트의 역할 이름
  if (normalized === "reaction") return "eating";
  if (normalized === "overview") return "display";

  return undefined;
}

function extractKeywords(label: string) {
  return cleanScript(label)
    .toLowerCase()
    .split(/[^a-z0-9가-힣]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function getKeywordOverlapScore(a: string, b: string) {
  const aTokens = new Set(extractKeywords(a));
  const bTokens = new Set(extractKeywords(b));

  if (aTokens.size === 0 || bTokens.size === 0) {
    return 0;
  }

  let overlap = 0;

  for (const token of aTokens) {
    if (bTokens.has(token)) {
      overlap += 1;
    }
  }

  return overlap / Math.max(aTokens.size, bTokens.size);
}

function getOverlapRatio(a: ParsedCutRow, b: ParsedCutRow) {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);

  if (overlap <= 0) {
    return 0;
  }

  const shorter = Math.min(a.end - a.start, b.end - b.start);
  return shorter > 0 ? overlap / shorter : 0;
}

function isSameSceneFamily(a: ParsedCutRow, b: ParsedCutRow) {
  const overlapRatio = getOverlapRatio(a, b);
  const startGap = Math.abs(a.start - b.start);
  const endGap = Math.abs(a.end - b.end);
  const keywordOverlap = getKeywordOverlapScore(a.label, b.label);
  const aRole =
    a.shotType === "food_detail" ? inferFoodDetailRole(a) : undefined;
  const bRole =
    b.shotType === "food_detail" ? inferFoodDetailRole(b) : undefined;
  const sameFoodRole =
    a.shotType === "food_detail" &&
    b.shotType === "food_detail" &&
    aRole === bRole;

  if (overlapRatio >= 0.45) {
    return true;
  }

  // 진열/쇼케이스 계열은 너무 쉽게 같은 장면으로 묶지 않는다.
  // 그래야 대표 display 후보 하나가 후보 단계에서 통째로 사라지지 않는다.
  if (aRole === "display" || bRole === "display") {
    return (
      sameFoodRole &&
      startGap <= 6 &&
      endGap <= 6 &&
      keywordOverlap >= 0.55
    );
  }

  if (
    startGap <= 8 &&
    endGap <= 8 &&
    a.shotType === b.shotType &&
    (keywordOverlap >= 0.3 || sameFoodRole)
  ) {
    return true;
  }

  if (
    a.shotType === "food_detail" &&
    b.shotType === "food_detail" &&
    startGap <= 10 &&
    endGap <= 10 &&
    keywordOverlap >= 0.4
  ) {
    return true;
  }

  return false;
}

function inferFoodDetailRole(input: string | ParsedCutRow): FoodDetailRole {
  if (typeof input !== "string" && input.detailRole) {
    return input.detailRole;
  }

  const normalized = cleanScript(typeof input === "string" ? input : input.label).toLowerCase();

  if (
    /(먹는|먹자마자|한입|한 입|표정|반응|즐기는|손님들이.*즐기|대화하는)/.test(
      normalized,
    )
  ) {
    return "eating";
  }

  if (
    /(자르|잘린|흘러|열리|뿌리|들어올리|벗겨|제거|조리|굽|붓|올리)/.test(
      normalized,
    )
  ) {
    return "action";
  }

  if (
    /(상차림|테이블|세팅|접시에 담긴|놓인 테이블|음료와.*함께|항공샷)/.test(
      normalized,
    )
  ) {
    return "serving";
  }

  if (
    /(쇼케이스|진열|매대|진열대|display|전시|여러.*케이크|다양한.*빵)/.test(
      normalized,
    )
  ) {
    return "display";
  }

  return "closeup";
}

function isBridgeCandidate(row: ParsedCutRow) {
  if (row.shotType === "interior") {
    return true;
  }

  if (row.shotType === "location") {
    return getKeywordOverlapScore(
      row.label,
      "전경 입구 입구 주변 매장 진입 외부 분위기 실내 분위기",
    ) >= 0.12;
  }

  if (row.shotType === "food_detail") {
    const role = inferFoodDetailRole(row);
    return role === "serving" || role === "display";
  }

  return false;
}

function scoreCutCandidate(row: ParsedCutRow) {
  const duration = row.end - row.start;
  let score = 0;

  if (row.shotType === "food_hook") {
    score = -Math.abs(duration - 2.3);
  } else if (row.shotType === "ending") {
    score = -Math.abs(duration - 2.8) + 0.1;
  } else if (row.shotType === "food_detail") {
    const role = inferFoodDetailRole(row);

    if (role === "action" || role === "eating") {
      score = -Math.abs(duration - 2.6) + 0.08;
    } else if (role === "display" || role === "serving") {
      score = -Math.abs(duration - 3.0) + 0.04;
    } else {
      score = -Math.abs(duration - 2.8);
    }
  } else {
    score = -Math.abs(duration - 2.9);
  }

  const centeredHook = (row.hookStrength - 5.5) / 4.5;
  const centeredClarity = (row.visualClarity - 5.5) / 4.5;
  const centeredImpact = (row.shortformImpact - 5.5) / 4.5;
  const hookBonus = centeredHook * 0.4;
  const clarityBonus = centeredClarity * 0.32;
  const impactBonus = centeredImpact * 0.4;

  if (row.shotType === "food_hook") {
    score += hookBonus + clarityBonus + impactBonus;
  } else if (row.shotType === "food_detail") {
    score += hookBonus * 0.22 + clarityBonus + impactBonus;
  } else if (row.shotType === "ending") {
    score += clarityBonus + impactBonus * 0.8;
  } else {
    score += clarityBonus;
  }

  return score;
}

function mapRemovalReasonKo(reason: string) {
  switch (reason) {
    case "start<0":
      return "시작 시간이 0초보다 작아서 제외되었습니다.";
    case "invalid_range":
      return "시작/종료 시간이 올바르지 않아 제외되었습니다.";
    case "end>videoDuration":
      return "클립 종료 시간이 원본 영상 길이를 넘어가서 제외되었습니다.";
    case "too_short":
      return "클립 길이가 너무 짧아서 제외되었습니다.";
    case "too_long":
      return "클립 길이가 너무 길어서 제외되었습니다.";
    case "duplicate_candidate":
      return "비슷한 시간대나 같은 장면 계열의 후보가 이미 있어 중복 후보로 제외되었습니다.";
    case "not_selected":
      return "최종 선택 점수와 구조 우선순위에서 다른 후보에 밀려 제외되었습니다.";
    default:
      return "선택 기준에 맞지 않아 제외되었습니다.";
  }
}

function buildUnselectedReason(
  row: ParsedCutRow,
  selected: ParsedCutRow[],
) {
  const baseScore = Number(scoreCutCandidate(row).toFixed(3));
  const diversityAdjustment = Number(
    getDiversityAdjustment(row, selected).toFixed(3),
  );
  const totalScore = Number((baseScore + diversityAdjustment).toFixed(3));
  const detailRole =
    row.shotType === "food_detail" ? inferFoodDetailRole(row) : undefined;

  const sameTypeSelected = selected.filter(
    (picked) => picked.shotType === row.shotType,
  );
  const sameSceneFamilySelected = selected.filter((picked) =>
    isSameSceneFamily(row, picked),
  );
  const higherScoredSameType = sameTypeSelected
    .map((picked) => ({
      label: picked.label,
      totalScore: Number(
        (
          scoreCutCandidate(picked) + getDiversityAdjustment(picked, selected)
        ).toFixed(3),
      ),
    }))
    .filter((picked) => picked.totalScore >= totalScore)
    .sort((a, b) => b.totalScore - a.totalScore)
    .slice(0, 2);

  const comparedTo = [
    ...sameSceneFamilySelected.map((picked) => picked.label),
    ...higherScoredSameType.map((picked) => picked.label),
  ].filter((label, index, array) => array.indexOf(label) === index);

  const notes: string[] = [];

  if (sameSceneFamilySelected.length > 0) {
    notes.push("같은 장면 계열(scene family) 후보가 이미 선택되어 중복 방지 기준에 걸렸습니다.");
  }

  if (row.shotType === "food_hook" && sameTypeSelected.length >= 2) {
    notes.push("도입 훅 슬롯은 제한적이라 더 점수가 높은 food_hook 후보가 우선 선택되었습니다.");
  }

  if (row.shotType === "location" && sameTypeSelected.length >= 1) {
    notes.push("공간 정보(location) 슬롯은 제한적이라 더 적합한 위치 컷이 먼저 선택되었습니다.");
  }

  if (row.shotType === "interior" && sameTypeSelected.length >= 1) {
    notes.push("공간 정보(interior) 슬롯은 제한적이라 더 적합한 내부 컷이 먼저 선택되었습니다.");
  }

  if (
    row.shotType === "food_detail" &&
    detailRole === "display" &&
    selected.some(
      (picked) =>
        picked.shotType === "food_detail" &&
        inferFoodDetailRole(picked) === "display",
    )
  ) {
    notes.push("대표 display 컷이 이미 확보되어 추가 display 후보로서 우선순위가 낮아졌습니다.");
  }

  if (higherScoredSameType.length > 0) {
    notes.push(
      `같은 타입 안에서 더 높은 점수를 받은 후보가 있어 밀렸습니다 (내 점수 ${totalScore.toFixed(2)}).`,
    );
  }

  if (notes.length === 0) {
    notes.push(
      `최종 구조 슬롯과 점수 비교에서 다른 후보가 우선 선택되었습니다 (내 점수 ${totalScore.toFixed(2)}).`,
    );
  }

  return {
    reasonKo: notes.join(" "),
    detailRole,
    baseScore,
    diversityAdjustment,
    totalScore,
    comparedTo,
  };
}

function getDiversityAdjustment(
  candidate: ParsedCutRow,
  selected: ParsedCutRow[],
) {
  if (selected.length === 0) {
    return 0;
  }

  let adjustment = 0;
  const recent = selected.slice(-2);
  const hasSameType = selected.some((picked) => picked.shotType === candidate.shotType);
  const maxKeywordOverlap = Math.max(
    ...selected.map((picked) => getKeywordOverlapScore(candidate.label, picked.label)),
  );

  if (!hasSameType) {
    adjustment += 0.28;
  }

  if (candidate.shotType === "food_detail") {
    const candidateRole = inferFoodDetailRole(candidate);

    if (
      candidateRole === "display" &&
      !selected.some(
        (picked) =>
          picked.shotType === "food_detail" &&
          inferFoodDetailRole(picked) === "display",
      )
    ) {
      adjustment += 0.18;
    }

    if (maxKeywordOverlap < 0.25) {
      adjustment += 0.22;
    }

    if (
      recent.some(
        (picked) =>
          picked.shotType === "food_detail" &&
          (getKeywordOverlapScore(candidate.label, picked.label) >= 0.4 ||
            inferFoodDetailRole(picked) === candidateRole),
      )
    ) {
      adjustment -= 0.35;
    }
  }

  if (recent.some((picked) => picked.shotType === candidate.shotType)) {
    adjustment -= 0.15;
  }

  // 훅 2개 직후 첫 연결 구간에서는 완충 성격 후보를 약하게 우대한다.
  // 단, 별도 슬롯으로 강제하지 않고 점수에만 작게 반영한다.
  if (
    selected.length === 2 &&
    selected[0]?.shotType === "food_hook" &&
    (selected[1]?.shotType === "food_hook" ||
      selected[1]?.shotType === "food_detail") &&
    isBridgeCandidate(candidate)
  ) {
    adjustment += 0.16;
  }

  if (maxKeywordOverlap >= 0.5) {
    adjustment -= 0.4;
  } else if (maxKeywordOverlap >= 0.35) {
    adjustment -= 0.2;
  }

  return adjustment;
}

function validateCandidateRows(
  rows: ParsedCutRow[],
  videoDuration?: number,
) {
  const valid: ParsedCutRow[] = [];
  const removed: CandidateSelectionLog[] = [];

  for (const row of rows) {
    const duration = row.end - row.start;

    if (row.start < 0) {
      removed.push({ ...row, reason: "start<0" });
      continue;
    }

    if (!Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end <= row.start) {
      removed.push({ ...row, reason: "invalid_range" });
      continue;
    }

    if (videoDuration && row.end > videoDuration + 0.01) {
      removed.push({ ...row, reason: "end>videoDuration" });
      continue;
    }

    if (duration < 1.8) {
      removed.push({ ...row, reason: "too_short" });
      continue;
    }

    if (duration > 5) {
      removed.push({ ...row, reason: "too_long" });
      continue;
    }

    valid.push(row);
  }

  return {
    valid,
    removed,
  };
}

function dedupeCutRows(rows: ParsedCutRow[]) {
  const deduped: ParsedCutRow[] = [];
  const removed: CandidateSelectionLog[] = [];

  for (const row of rows) {
    const duplicateOf = deduped.find((picked) => {
      const overlap = Math.min(picked.end, row.end) - Math.max(picked.start, row.start);
      const almostSameWindow =
        Math.abs(picked.start - row.start) < 1.5 &&
        Math.abs(picked.end - row.end) < 1.5;
      const sameTypeSimilarLabel =
        picked.shotType === row.shotType &&
        getKeywordOverlapScore(picked.label, row.label) >= 0.6;
      const sameFoodRoleSimilarLabel =
        picked.shotType === "food_detail" &&
        row.shotType === "food_detail" &&
        inferFoodDetailRole(picked) === inferFoodDetailRole(row) &&
        getKeywordOverlapScore(picked.label, row.label) >= 0.45;
      const sameSceneFamily =
        picked.shotType === row.shotType &&
        isSameSceneFamily(picked, row);

      return (
        overlap >= 0.75 ||
        almostSameWindow ||
        sameTypeSimilarLabel ||
        sameFoodRoleSimilarLabel ||
        sameSceneFamily
      );
    });

    if (duplicateOf) {
      removed.push({
        ...row,
        reason: "duplicate_candidate",
      });
      continue;
    }

    deduped.push(row);
  }

  return {
    deduped,
    removed,
  };
}

function reorderCutRowsForStructure(rows: ParsedCutRow[]) {
  if (rows.length === 0) {
    return rows;
  }

  const remaining = [...rows];
  const ordered: ParsedCutRow[] = [];

  const takeEarliest = (predicate: (row: ParsedCutRow) => boolean) => {
    let index = -1;
    let earliestStart = Number.POSITIVE_INFINITY;

    remaining.forEach((row, candidateIndex) => {
      if (!predicate(row)) {
        return;
      }

      if (row.start < earliestStart) {
        earliestStart = row.start;
        index = candidateIndex;
      }
    });

    if (index === -1) {
      return null;
    }

    const [row] = remaining.splice(index, 1);
    ordered.push(row);
    return row;
  };

  const takeAllSorted = (predicate: (row: ParsedCutRow) => boolean) => {
    const matches = remaining
      .filter(predicate)
      .sort((a, b) => a.start - b.start);

    for (const row of matches) {
      const index = remaining.findIndex(
        (item) =>
          item.start === row.start &&
          item.end === row.end &&
          item.shotType === row.shotType &&
          item.label === row.label,
      );

      if (index === -1) {
        continue;
      }

      const [picked] = remaining.splice(index, 1);
      ordered.push(picked);
    }
  };

  // 도입부는 음식 훅 1개를 최우선으로 배치한다.
  takeEarliest((row) => row.shotType === "food_hook");

  // 초반에는 위치/내부 컷을 1~2개만 짧게 배치한다.
  if (!takeEarliest((row) => row.shotType === "location")) {
    takeEarliest((row) => row.shotType === "interior");
  }

  if (ordered.length < 4) {
    takeEarliest(
      (row) =>
        row.shotType === "location" || row.shotType === "interior",
    );
  }

  takeAllSorted((item) => item.shotType === "food_detail");
  takeAllSorted((item) => item.shotType === "food_hook");
  takeAllSorted((item) => item.shotType === "location");
  takeAllSorted((item) => item.shotType === "interior");
  takeAllSorted((item) => item.shotType === "ending");

  return ordered;
}

function pickBestCandidates(
  rows: ParsedCutRow[],
  minCount = 7,
  maxCount = 8,
) {
  const selected: ParsedCutRow[] = [];
  const remaining = [...rows];
  const selectionTrace: CutSelectionResult["selectionTrace"] = [];

  const getSelectedDuration = () =>
    selected.reduce((sum, row) => sum + (row.end - row.start), 0);

  const needsLengthRecovery = () =>
    getSelectedDuration() < TARGET_SELECTED_TOTAL_DURATION;

  const getAllowedMaxCount = () =>
    needsLengthRecovery() ? maxCount + MAX_EXTRA_RECOVERY_CUTS : maxCount;

  const getLengthRecoveryBoost = (candidate: ParsedCutRow) => {
    const shortage = TARGET_SELECTED_TOTAL_DURATION - getSelectedDuration();

    if (shortage <= 0) {
      return 0;
    }

    const duration = candidate.end - candidate.start;
    const longerThanBaseline = Math.max(0, duration - 2.4);
    const shortageWeight =
      shortage >= LENGTH_RECOVERY_MARGIN ? 0.3 : 0.18;

    return longerThanBaseline * shortageWeight;
  };

  const getSelectedDisplays = () =>
    selected.filter(
      (row) =>
        row.shotType === "food_detail" &&
        inferFoodDetailRole(row) === "display",
    );

  const getSameSceneFamilyFoodDetailCount = (candidate: ParsedCutRow) => {
    if (candidate.shotType !== "food_detail") {
      return 0;
    }

    return selected.filter(
      (picked) =>
        picked.shotType === "food_detail" && isSameSceneFamily(candidate, picked),
    ).length;
  };

  const isDistinctDisplayEnough = (candidate: ParsedCutRow) => {
    if (
      candidate.shotType !== "food_detail" ||
      inferFoodDetailRole(candidate) !== "display"
    ) {
      return false;
    }

    const displays = getSelectedDisplays();

    if (displays.length >= 2) {
      return false;
    }

    return displays.every((picked) => {
      if (isSameSceneFamily(candidate, picked)) {
        return false;
      }

      return getKeywordOverlapScore(candidate.label, picked.label) < 0.35;
    });
  };

  const canReuseHookAsAppeal = (candidate: ParsedCutRow) => {
    if (candidate.shotType !== "food_hook") {
      return false;
    }

    if (candidate.visualClarity < 7 || candidate.shortformImpact < 7) {
      return false;
    }

    return isDistinctEnough(candidate);
  };

  const takeBest = (
    slot: string,
    predicate: (row: ParsedCutRow) => boolean,
  ) => {
    let bestIndex = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestBaseScore = 0;
    let bestDiversityAdjustment = 0;

    remaining.forEach((row, index) => {
      if (!predicate(row)) {
        return;
      }

      const baseScore = scoreCutCandidate(row);
      const diversityAdjustment = getDiversityAdjustment(row, selected);
      const lengthRecoveryBoost = getLengthRecoveryBoost(row);
      const totalScore = baseScore + diversityAdjustment + lengthRecoveryBoost;

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestIndex = index;
        bestBaseScore = baseScore;
        bestDiversityAdjustment = diversityAdjustment;
      }
    });

    if (bestIndex === -1) {
      return null;
    }

    const [row] = remaining.splice(bestIndex, 1);
    selected.push(row);
    selectionTrace.push({
      slot,
      start: row.start,
      end: row.end,
      shotType: row.shotType,
      label: row.label,
      detailRole:
        row.shotType === "food_detail"
          ? inferFoodDetailRole(row)
          : undefined,
      baseScore: Number(bestBaseScore.toFixed(3)),
      diversityAdjustment: Number(bestDiversityAdjustment.toFixed(3)),
      totalScore: Number(bestScore.toFixed(3)),
      hookStrength: row.hookStrength,
      visualClarity: row.visualClarity,
      shortformImpact: row.shortformImpact,
    });
    return row;
  };

  const isDistinctEnough = (
    candidate: ParsedCutRow,
    allowLengthRecovery = false,
  ) => {
    if (
      getSameSceneFamilyFoodDetailCount(candidate) >= 1 &&
      !(
        allowLengthRecovery &&
        needsLengthRecovery() &&
        candidate.shotType === "food_detail"
      )
    ) {
      return false;
    }

    return selected.every((picked) => {
      if (getOverlapRatio(candidate, picked) >= 0.45) {
        return false;
      }

      if (isSameSceneFamily(candidate, picked)) {
        if (
          allowLengthRecovery &&
          needsLengthRecovery() &&
          candidate.shotType === "food_detail" &&
          picked.shotType === "food_detail" &&
          inferFoodDetailRole(candidate) !== inferFoodDetailRole(picked) &&
          getKeywordOverlapScore(candidate.label, picked.label) < 0.35
        ) {
          return true;
        }

        if (candidate.shotType === picked.shotType) {
          return false;
        }

        if (
          candidate.shotType === "food_detail" &&
          picked.shotType === "food_detail"
        ) {
          return false;
        }
      }

      if (
        candidate.shotType === picked.shotType &&
        getKeywordOverlapScore(candidate.label, picked.label) >= 0.7
      ) {
        return false;
      }

      if (
        candidate.shotType === "food_detail" &&
        picked.shotType === "food_detail" &&
        inferFoodDetailRole(candidate) === inferFoodDetailRole(picked) &&
        getKeywordOverlapScore(candidate.label, picked.label) >= 0.45
      ) {
        return false;
      }

      return true;
    });
  };

  takeBest(
    "opening_hook_1",
    (row) => row.shotType === "food_hook",
  );
  takeBest(
    "food_variety_display",
    (row) =>
      row.shotType === "food_detail" &&
      inferFoodDetailRole(row) === "display" &&
      isDistinctEnough(row),
  );
  takeBest(
    "space_location",
    (row) => row.shotType === "location" && isDistinctEnough(row),
  );
  takeBest(
    "space_interior",
    (row) => row.shotType === "interior" && isDistinctEnough(row),
  );
  takeBest(
    "ending",
    (row) => row.shotType === "ending" && isDistinctEnough(row),
  );
  takeBest(
    "food_appeal_1",
    (row) =>
      (
        row.shotType === "food_detail" &&
        ["action", "closeup", "serving", "eating"].includes(
          inferFoodDetailRole(row),
        ) &&
        isDistinctEnough(row)
      ) ||
      canReuseHookAsAppeal(row),
  );
  takeBest(
    "food_variety_display_2",
    (row) => isDistinctDisplayEnough(row) && isDistinctEnough(row),
  );
  takeBest(
    "food_appeal_2",
    (row) =>
      (
        row.shotType === "food_detail" &&
        ["action", "closeup", "eating", "serving"].includes(
          inferFoodDetailRole(row),
        ) &&
        isDistinctEnough(row)
      ) ||
      canReuseHookAsAppeal(row),
  );

  const preferredFillOrder: Array<{
    name: string;
    predicate: (row: ParsedCutRow) => boolean;
  }> = [
    {
      name: "food_hook",
      predicate: (row) => row.shotType === "food_hook",
    },
    {
      name: "interior",
      predicate: (row) => row.shotType === "interior",
    },
    {
      name: "location",
      predicate: (row) => row.shotType === "location",
    },
    {
      name: "food_serving",
      predicate: (row) =>
        row.shotType === "food_detail" &&
        inferFoodDetailRole(row) === "serving",
    },
    {
      name: "food_action",
      predicate: (row) =>
        row.shotType === "food_detail" &&
        inferFoodDetailRole(row) === "action",
    },
    {
      name: "food_eating",
      predicate: (row) =>
        row.shotType === "food_detail" &&
        inferFoodDetailRole(row) === "eating",
    },
    {
      name: "food_closeup",
      predicate: (row) =>
        (
          row.shotType === "food_detail" &&
          inferFoodDetailRole(row) === "closeup"
        ) ||
        canReuseHookAsAppeal(row),
    },
    {
      name: "food_display",
      predicate: (row) => isDistinctDisplayEnough(row),
    },
    {
      name: "ending",
      predicate: (row) => row.shotType === "ending",
    },
  ];

  for (const entry of preferredFillOrder) {
    while (selected.length < getAllowedMaxCount()) {
      let bestIndex = -1;
      let bestScore = Number.NEGATIVE_INFINITY;
      let bestBaseScore = 0;
      let bestDiversityAdjustment = 0;

      remaining.forEach((row, index) => {
        if (!entry.predicate(row) || !isDistinctEnough(row, true)) {
          return;
        }

        const baseScore = scoreCutCandidate(row);
        const diversityAdjustment = getDiversityAdjustment(row, selected);
        const lengthRecoveryBoost = getLengthRecoveryBoost(row);
        const totalScore = baseScore + diversityAdjustment + lengthRecoveryBoost;

        if (totalScore > bestScore) {
          bestScore = totalScore;
          bestIndex = index;
          bestBaseScore = baseScore;
          bestDiversityAdjustment = diversityAdjustment;
        }
      });

      if (bestIndex === -1) {
        break;
      }

      const [row] = remaining.splice(bestIndex, 1);
      selected.push(row);
      selectionTrace.push({
        slot: `fill_${entry.name}`,
        start: row.start,
        end: row.end,
        shotType: row.shotType,
        label: row.label,
        detailRole:
          row.shotType === "food_detail"
            ? inferFoodDetailRole(row)
            : undefined,
        baseScore: Number(bestBaseScore.toFixed(3)),
        diversityAdjustment: Number(bestDiversityAdjustment.toFixed(3)),
        totalScore: Number(bestScore.toFixed(3)),
        hookStrength: row.hookStrength,
        visualClarity: row.visualClarity,
        shortformImpact: row.shortformImpact,
      });
    }
  }

  if (selected.length < minCount || needsLengthRecovery()) {
    const fallbackPriority = [
      (row: ParsedCutRow) =>
        row.shotType === "food_detail" &&
        inferFoodDetailRole(row) === "display",
      (row: ParsedCutRow) => row.shotType === "food_hook",
      (row: ParsedCutRow) => row.shotType === "interior",
      (row: ParsedCutRow) => row.shotType === "location",
      (row: ParsedCutRow) =>
        row.shotType === "food_detail" &&
        inferFoodDetailRole(row) === "eating",
      (row: ParsedCutRow) =>
        row.shotType === "food_detail" &&
        inferFoodDetailRole(row) === "action",
      (row: ParsedCutRow) => row.shotType === "food_detail",
      (row: ParsedCutRow) => true,
    ];

    for (const predicate of fallbackPriority) {
      for (const row of remaining) {
        if (
          selected.length >= getAllowedMaxCount() ||
          (selected.length >= minCount && !needsLengthRecovery())
        ) {
          break;
        }

        if (!predicate(row) || !isDistinctEnough(row, true)) {
          continue;
        }

        selected.push(row);
        selectionTrace.push({
          slot: "fallback_fill",
          start: row.start,
          end: row.end,
          shotType: row.shotType,
          label: row.label,
          detailRole:
            row.shotType === "food_detail"
              ? inferFoodDetailRole(row)
              : undefined,
          baseScore: Number(scoreCutCandidate(row).toFixed(3)),
          diversityAdjustment: Number(
            getDiversityAdjustment(row, selected.slice(0, -1)).toFixed(3),
          ),
          totalScore: Number(
            (
              scoreCutCandidate(row) +
              getDiversityAdjustment(row, selected.slice(0, -1))
            ).toFixed(3),
          ),
          hookStrength: row.hookStrength,
          visualClarity: row.visualClarity,
          shortformImpact: row.shortformImpact,
        });
      }

      if (
        selected.length >= getAllowedMaxCount() ||
        (selected.length >= minCount && !needsLengthRecovery())
      ) {
        break;
      }
    }
  }

  return {
    selected,
    selectionTrace,
    selectionMode: selected.length >= minCount ? "normal" : "fallback",
  } as const;
}

function buildCutSelectionResult(
  rows: ParsedCutRow[],
  parseIssues: CutParseIssue[] = [],
  videoDuration?: number,
): CutSelectionResult {
  const validation = validateCandidateRows(rows, videoDuration);
  const dedupe = dedupeCutRows(validation.valid);
  const picked = pickBestCandidates(dedupe.deduped);
  const reordered = reorderCutRowsForStructure(picked.selected);
  const reorderedSet = new Set(
    reordered.map((row) => `${row.start}-${row.end}-${row.shotType}-${row.label}`),
  );

  const unselected = dedupe.deduped
    .filter(
      (row) =>
        !reorderedSet.has(`${row.start}-${row.end}-${row.shotType}-${row.label}`),
    )
    .map((row) => ({
      ...row,
      reason: "not_selected",
      ...buildUnselectedReason(row, reordered),
    }));

  const localizedValidationRemoved = validation.removed.map((row) => ({
    ...row,
    reasonKo: mapRemovalReasonKo(row.reason),
  }));
  const localizedDedupeRemoved = dedupe.removed.map((row) => ({
    ...row,
    reasonKo: mapRemovalReasonKo(row.reason),
  }));

  return {
    candidates: dedupe.deduped,
    selected: reordered,
    removed: [
      ...localizedValidationRemoved,
      ...localizedDedupeRemoved,
      ...unselected,
    ],
    parseIssues,
    candidateDiagnostics: dedupe.deduped.map((row) => ({
      start: row.start,
      end: row.end,
      shotType: row.shotType,
      label: row.label,
      detailRole:
        row.shotType === "food_detail"
          ? inferFoodDetailRole(row)
          : undefined,
      baseScore: Number(scoreCutCandidate(row).toFixed(3)),
      isBridgeCandidate: isBridgeCandidate(row),
      hookStrength: row.hookStrength,
      visualClarity: row.visualClarity,
      shortformImpact: row.shortformImpact,
    })),
    selectionTrace: picked.selectionTrace,
    selectionMode: picked.selectionMode,
  };
}

function validateCutDurations(segments: AnalysisSegment[]) {
  if (segments.length === 0) {
    return;
  }

  const durations = segments.map((segment) => segment.end - segment.start);
  const tooShortCuts = segments.filter(
    (segment) => segment.end - segment.start < 1.5,
  );
  const twoSecondCuts = durations.filter(
    (duration) => duration >= 1.8 && duration <= 2.8,
  );
  const longCuts = durations.filter((duration) => duration >= 3 && duration <= 4);

  if (tooShortCuts.length > 0) {
    console.warn(
      `[Gemini] 컷 길이 권장 이탈: 1.5초 미만 컷 ${tooShortCuts.length}개`,
      tooShortCuts.map(
        (segment) =>
          `${segment.start.toFixed(1)}~${segment.end.toFixed(1)}(${(
            segment.end - segment.start
          ).toFixed(1)}s)`,
      ),
    );
  }

  if (twoSecondCuts.length < Math.ceil(segments.length * 0.6)) {
    console.warn(
      `[Gemini] 컷 길이 권장 이탈: 2초대 컷 비중 부족 total=${segments.length}, twoSecond=${twoSecondCuts.length}, long=${longCuts.length}`,
    );
  }
}

function parseCutsTable(text: string, videoDuration?: number): CutSelectionResult {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("|"));

  const rows = lines.filter((line) => {
    if (line.includes(":---")) return false;
    if (line.includes("시간") && line.includes("화면")) return false;
    return true;
  });

  const parsedRows: ParsedCutRow[] = [];
  const parseIssues: CutParseIssue[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const cols = rows[i]
      .split("|")
      .map((col) => col.trim())
      .filter(Boolean);

    if (cols.length < 3) {
      parseIssues.push({
        line: rows[i],
        reason: "missing_columns",
      });
      continue;
    }

    try {
      const { start, end } = parseTimeRange(cols[0]);
      const exactShotType = parseShotType(cols[1] ?? "");
      const shotType = exactShotType ?? remapUnknownShotType(cols[1] ?? "");
      const visual = cols[2] ?? "";

      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        parseIssues.push({
          line: rows[i],
          reason: "invalid_range",
        });
        continue;
      }

      if (!shotType) {
        parseIssues.push({
          line: rows[i],
          reason: "invalid_type",
        });
        continue;
      }

      if (!exactShotType) {
        parseIssues.push({
          line: rows[i],
          reason: "type_remapped",
        });
      }

      const hasExplicitDetailRoleColumn = cols.length >= 7;
      const detailRole = hasExplicitDetailRoleColumn
        ? parseFoodDetailRole(cols[3])
        : undefined;
      const scoreStartIndex = hasExplicitDetailRoleColumn ? 4 : 3;
      const legacyScale = hasExplicitDetailRoleColumn ? 10 : 5;

      parsedRows.push({
        start,
        end,
        shotType,
        label: visual || `구간 ${i + 1}`,
        detailRole,
        hookStrength: parseTenPointScore(cols[scoreStartIndex], 6, legacyScale),
        visualClarity: parseTenPointScore(cols[scoreStartIndex + 1], 6, legacyScale),
        shortformImpact: parseTenPointScore(cols[scoreStartIndex + 2], 6, legacyScale),
      });
    } catch {
      parseIssues.push({
        line: rows[i],
        reason: "time_parse_failed",
      });
      continue;
    }
  }

  const selection = buildCutSelectionResult(
    parsedRows,
    parseIssues,
    videoDuration,
  );
  const segments = selection.selected.map(({ start, end, shotType, label }) => ({
    start,
    end,
    shotType,
    label,
  }));

  if (segments.length === 0) {
    throw new Error(`Gemini cuts table 파싱 실패\nraw:\n${text}`);
  }

  if (parseIssues.length > 0) {
    console.warn(
      `[Gemini] cuts parse 이슈 ${parseIssues.length}개`,
      parseIssues.slice(0, 10),
    );
  }

  validateCutDurations(segments);

  return selection;
}

function splitSubtitleChunks(value: string) {
  return value
    .split("/")
    .map((item) => cleanScript(item))
    .filter(Boolean);
}

function collapseSpeechText(value: string) {
  return cleanScript(value)
    .replace(/[.,!?~…'"“”‘’:/\-]/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
}

function splitLongSubtitleText(text: string): string[] {
  const normalized = cleanScript(text);

  if (normalized.length <= MAX_SUBTITLE_TEXT_LENGTH) {
    return [normalized];
  }

  const words = normalized.split(" ").filter(Boolean);
  const chunks: string[] = [];
  let current = "";

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;

    if (next.length <= MAX_SUBTITLE_TEXT_LENGTH) {
      current = next;
      continue;
    }

    if (current) {
      chunks.push(current);
      current = word;
      continue;
    }

    chunks.push(word.slice(0, MAX_SUBTITLE_TEXT_LENGTH));
    current = word.slice(MAX_SUBTITLE_TEXT_LENGTH).trim();
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.flatMap((chunk) =>
    chunk.length > MAX_SUBTITLE_TEXT_LENGTH ? splitLongSubtitleText(chunk) : [chunk],
  );
}

function buildSubtitleChunksFromNarration(narration: string): string[] {
  const source = cleanScript(narration);

  if (!source) {
    return [];
  }

  const sentenceLikeChunks = source
    .split(/(?<=[.!?。！？])\s+|(?<=,)\s+|(?<=\.)\s+/)
    .map((item) => cleanScript(item))
    .filter(Boolean);

  return sentenceLikeChunks.flatMap((chunk) => splitLongSubtitleText(chunk));
}

function subtitleChunksMatchNarration(narration: string, chunks: string[]) {
  return collapseSpeechText(narration) === collapseSpeechText(chunks.join(" "));
}

function normalizeSubtitleChunks(texts: string[], fallbackSource: string[]) {
  const normalized = texts
    .map((item) => cleanScript(item))
    .filter(Boolean);

  const fallback = fallbackSource
    .map((item) => cleanScript(item))
    .filter(Boolean);

  let fallbackIndex = 0;

  while (
    normalized.length < MIN_SUBTITLE_CHUNKS &&
    fallbackIndex < fallback.length
  ) {
    normalized.push(fallback[fallbackIndex]);
    fallbackIndex += 1;
  }

  while (normalized.length < MIN_SUBTITLE_CHUNKS) {
    normalized.push(`매장 정보 ${normalized.length + 1}`);
  }

  return normalized;
}

function buildSubtitleItems(texts: string[]): SubtitleItem[] {
  const safeTexts = texts.filter(Boolean);

  if (safeTexts.length === 0) {
    return [];
  }

  const unit = EARLY_INFO_DURATION / safeTexts.length;

  return safeTexts.map((text, index) => ({
    start: index * unit,
    end:
      index === safeTexts.length - 1
        ? EARLY_INFO_DURATION
        : (index + 1) * unit,
    text,
  }));
}

function buildFallbackSubtitleChunks(
  narration: string,
  heroSubtitle?: string,
): string[] {
  const baseChunks = buildSubtitleChunksFromNarration(
    narration || heroSubtitle || "매장 정보 소개",
  );

  return normalizeSubtitleChunks(baseChunks, [
    heroSubtitle ?? "",
    narration,
    "매장 정보 소개",
  ]);
}

function parseScriptResult(
  text: string,
  segments: AnalysisSegment[],
  storeInfo?: StoreInfo,
): AnalysisResult {
  const addressDisplay = getAddressDisplay(storeInfo?.addressDisplay);
  const heroTitle =
    addressDisplay === "none"
      ? ""
      : deriveRegionTitle(storeInfo?.address, addressDisplay) ||
        pickField(text, ["제목", "heroTitle", "title"]) ||
        (isRestaurantContent(storeInfo?.contentType) ? "맛집 숏폼" : "");
  const heroSubtitle =
    storeInfo?.subtitle?.trim() ||
    pickField(text, ["부제목", "heroSubtitle", "subtitle"]) ||
    undefined;
  const narration =
    pickField(text, ["내레이션", "narration", "스크립트", "대본"]) ||
    [getContentAddress(storeInfo), storeInfo?.strengths]
      .filter(Boolean)
      .join(". ");
  const subtitleChunkRaw = pickField(text, [
    "자막문장들",
    "subtitleChunks",
    "subtitles",
  ]);
  const requestedSubtitleChunks = splitSubtitleChunks(subtitleChunkRaw);
  const subtitleChunks =
    requestedSubtitleChunks.length > 0 &&
    subtitleChunksMatchNarration(narration, requestedSubtitleChunks)
      ? normalizeSubtitleChunks(requestedSubtitleChunks, [
        heroSubtitle ?? "",
        narration,
        getContentAddress(storeInfo),
        storeInfo?.strengths ?? "",
      ])
      : buildFallbackSubtitleChunks(narration, heroSubtitle);
  const subtitles = buildSubtitleItems(subtitleChunks);

  return {
    title: "맛집 숏폼",
    heroTitle,
    heroSubtitle,
    mood: "energetic",
    narration,
    bgmTags: ["food", "shortform", "instagram"],
    segments,
    subtitles,
  };
}

async function uploadVideoAndWaitUntilActive(ai: GoogleGenAI, videoPath: string) {
  console.log("[Gemini] 업로드 시작");

  let uploaded = (await ai.files.upload({
    file: videoPath,
    config: {
      mimeType: "video/mp4",
    },
  })) as GeminiFileLike;

  if (!uploaded.name) {
    throw new Error("Gemini 업로드 결과에 file name이 없습니다.");
  }

  console.log("[Gemini] 업로드 완료:", uploaded.name);
  console.log("[Gemini] 업로드 직후 상태:", fileStateToString(uploaded));

  if (fileStateToString(uploaded) !== "ACTIVE") {
    console.log("[Gemini] 파일 ACTIVE 대기 시작");
    uploaded = await waitUntilFileActive(ai, uploaded.name);
  }

  const fileUri = getFileUri(uploaded);
  const mimeType = getMimeType(uploaded);

  if (!fileUri) {
    throw new Error("Gemini ACTIVE 파일에서 fileUri를 찾지 못했습니다.");
  }

  return {
    fileUri,
    mimeType,
  };
}

async function requestCutsWithGemini(
  ai: GoogleGenAI,
  videoPath: string,
  storeInfo?: StoreInfo,
  jobId?: string,
  videoDuration?: number,
  sceneChunks: SceneChunk[] = [],
  sourceParts: SourcePartRange[] = [],
) {
  const prompt = `${loadPrompt("shortform-cuts.txt", storeInfo)}${buildSceneChunkPrompt(sceneChunks, storeInfo)}${buildSourcePartsPrompt(sourceParts)}`;
  const uploaded = await uploadVideoAndWaitUntilActive(ai, videoPath);

  console.log("[Gemini] 컷 분석 요청");

  const response = await generateContentWithRetry(ai, [
    {
      role: "user",
      parts: [
        {
          fileData: uploaded,
        },
        {
          text: prompt,
        },
      ],
    },
  ]);

  let text = response.text ?? "";

  console.log(
    `[Gemini cuts raw${jobId ? ` job=${jobId}` : ""}]\n`,
    text,
  );

  let selection: CutSelectionResult;

  try {
    if (!text.trim()) {
      throw new Error("Gemini 컷 분석 응답이 비어 있습니다.");
    }

    selection = parseCutsTable(text, videoDuration);
  } catch (firstError) {
    // 가끔 표 대신 영상 설명 글로 답한다. 같은 영상으로 형식만 다시 강조해 한 번 더 요청한다.
    console.warn("[Gemini] 컷 표 형식이 아니라 한 번 더 요청합니다:", firstError);

    const retryResponse = await generateContentWithRetry(ai, [
      {
        role: "user",
        parts: [
          { fileData: uploaded },
          {
            text: `${prompt}

### ⚠️ 다시 작성
직전 답변이 요청한 컷 표 형식이 아니었습니다. 설명 문장 없이, 위에서 요청한 컷 표 형식으로만 답하세요.`,
          },
        ],
      },
    ]);

    text = retryResponse.text ?? "";

    console.log(
      `[Gemini cuts raw retry${jobId ? ` job=${jobId}` : ""}]\n`,
      text,
    );

    if (!text.trim()) {
      throw new Error("Gemini 컷 분석 응답이 비어 있습니다.");
    }

    selection = parseCutsTable(text, videoDuration);
  }
  const segments = selection.selected.map(({ start, end, shotType, label }) => ({
    start,
    end,
    shotType,
    label,
  }));

  console.log(
    `[Gemini] 후보 컷 ${selection.candidates.length}개 / 최종 선택 ${segments.length}개 / mode=${selection.selectionMode}`,
  );

  if (jobId) {
    const paths = ensureJobDirs(jobId);
    fs.writeFileSync(paths.cutsRawPath, text, "utf-8");
    fs.writeFileSync(
      paths.cutsParsedPath,
      JSON.stringify(
        {
          candidates: selection.candidates,
          sceneChunks,
          candidateDiagnostics: selection.candidateDiagnostics,
          selected: segments,
          selectionTrace: selection.selectionTrace,
          removed: selection.removed,
          parseIssues: selection.parseIssues,
          selectionMode: selection.selectionMode,
        },
        null,
        2,
      ),
      "utf-8",
    );
  }

  return segments;
}

function buildCutSummary(segments: AnalysisSegment[]) {
  return segments
    .map(
      (segment, index) =>
        `${index + 1}. ${segment.start.toFixed(1)}~${segment.end.toFixed(1)} / ${segment.shotType} / ${segment.label}`,
    )
    .join("\n");
}

function buildScriptGroundingRules(segments: AnalysisSegment[], storeInfo?: StoreInfo) {
  const orderedHints = segments
    .map((segment, index) => {
      const ordinal = index + 1;
      return `- ${ordinal}번째 컷(${segment.start.toFixed(1)}~${segment.end.toFixed(1)}): ${segment.label}`;
    })
    .join("\n");

  return `### 🎯 컷-대본 정렬 규칙

- 아래 선택된 컷 순서를 절대 뒤집지 마세요.
- 초반 문장은 초반 컷을, 후반 문장은 후반 컷을 근거로 써야 합니다.
- 한 문장은 가능하면 바로 인접한 1~2개 컷만 근거로 삼으세요.
- 선택된 컷에 없는 포인트를 대본 핵심 문장으로 쓰지 마세요.
- 대본은 "좋은 ${isRestaurantContent(storeInfo?.contentType) ? "맛집 " : ""}소개문"보다 "이 컷 순서에 맞는 말"이어야 합니다.

### 🎬 컷 순서 기준

${orderedHints}`;
}

// TTS 원속도는 초당 약 5.4자(공백 제외). 1.1배속 정도까지만 빨라지도록 초당 6자로 분량을 잡는다.
const NARRATION_CHARS_PER_SECOND = 6;
const SCRIPT_LENGTH_TOLERANCE = 1.1;
const MAX_SCRIPT_ATTEMPTS = 3;

export type ScriptLengthOptions = {
  targetDurationSec?: number;
  charBudget?: number;
};

export function countNarrationChars(narration: string) {
  return narration.replace(/\s/g, "").length;
}

export function getNarrationCharBudget(targetDurationSec: number) {
  return Math.max(15, Math.floor(targetDurationSec * NARRATION_CHARS_PER_SECOND));
}

function buildScriptLengthRules(charBudget: number, targetDurationSec?: number) {
  const durationText = targetDurationSec
    ? `영상 길이는 약 ${targetDurationSec.toFixed(1)}초입니다. `
    : "";

  return `### ⏱️ 분량 제한 (위 분량 규칙보다 우선)

- ${durationText}내레이션은 **공백 제외 ${charBudget}자 이내**로 쓰세요.
- 이보다 길면 영상이 끝날 때 멘트가 중간에 잘립니다.
- 분량이 모자라면 문장 수를 줄이세요. 마지막 추천/여운 문장은 반드시 남기세요.`;
}

async function requestScriptWithGemini(
  ai: GoogleGenAI,
  segments: AnalysisSegment[],
  storeInfo?: StoreInfo,
  options: ScriptLengthOptions = {},
) {
  const prompt = loadPrompt("shortform-script.txt", storeInfo);
  const cutSummary = buildCutSummary(segments);
  const groundingRules = buildScriptGroundingRules(segments, storeInfo);
  const charBudget =
    options.charBudget ??
    (options.targetDurationSec
      ? getNarrationCharBudget(options.targetDurationSec)
      : undefined);
  const lengthRules = charBudget
    ? `\n${buildScriptLengthRules(charBudget, options.targetDurationSec)}\n`
    : "";

  let shortest: AnalysisResult | undefined;
  let retryFeedback = "";

  for (let attempt = 1; attempt <= MAX_SCRIPT_ATTEMPTS; attempt += 1) {
    console.log(
      `[Gemini] 대본 생성 요청 attempt=${attempt}${charBudget ? ` budget=${charBudget}자` : ""}`,
    );

    const response = await generateContentWithRetry(ai, [
      {
        role: "user",
        parts: [
          {
            text: `${prompt}
${lengthRules}
${groundingRules}

### 🎬 선택된 컷 요약

${cutSummary}
${retryFeedback}`,
          },
        ],
      },
    ]);

    const text = response.text ?? "";

    if (!text.trim()) {
      throw new Error("Gemini 대본 생성 응답이 비어 있습니다.");
    }

    console.log("[Gemini script raw]\n", text);

    const result = parseScriptResult(text, segments, storeInfo);

    if (!charBudget) {
      return result;
    }

    const chars = countNarrationChars(result.narration);

    if (!shortest || chars < countNarrationChars(shortest.narration)) {
      shortest = result;
    }

    if (chars <= charBudget * SCRIPT_LENGTH_TOLERANCE) {
      return result;
    }

    console.warn(`[Gemini] 대본이 너무 깁니다: ${chars}자 > ${charBudget}자`);

    retryFeedback = `
### ⚠️ 다시 작성
직전 대본이 공백 제외 ${chars}자로 너무 깁니다. 같은 규칙을 지키면서 **${charBudget}자 이내**로 다시 쓰세요.
직전 대본: ${result.narration}
`;
  }

  return shortest as AnalysisResult;
}

export async function analyzeVideoWithGemini(
  videoPath: string,
  storeInfo?: StoreInfo,
  jobId?: string,
  videoDuration?: number,
  sceneChunks: SceneChunk[] = [],
): Promise<AnalysisResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY가 없습니다.");
  }

  if (!fs.existsSync(videoPath)) {
    throw new Error(`영상 파일이 없습니다: ${videoPath}`);
  }

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
  });

  const segments = await requestCutsWithGemini(
    ai,
    videoPath,
    storeInfo,
    jobId,
    videoDuration,
    sceneChunks,
  );
  return requestScriptWithGemini(ai, segments, storeInfo);
}

export async function analyzeCutsWithGemini(
  videoPath: string,
  storeInfo?: StoreInfo,
  jobId?: string,
  videoDuration?: number,
  sceneChunks: SceneChunk[] = [],
  sourceParts: SourcePartRange[] = [],
): Promise<AnalysisSegment[]> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY가 없습니다.");
  }

  if (!fs.existsSync(videoPath)) {
    throw new Error(`영상 파일이 없습니다: ${videoPath}`);
  }

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
  });

  return requestCutsWithGemini(
    ai,
    videoPath,
    storeInfo,
    jobId,
    videoDuration,
    sceneChunks,
    sourceParts,
  );
}

export async function regenerateScriptWithGemini(
  segments: AnalysisSegment[],
  storeInfo?: StoreInfo,
  options: ScriptLengthOptions = {},
): Promise<AnalysisResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY가 없습니다.");
  }

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
  });

  return requestScriptWithGemini(ai, segments, storeInfo, options);
}
