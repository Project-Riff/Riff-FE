import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { SubtitleItem } from "./types";

const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const SCRIBE_MODEL_ID = process.env.ELEVENLABS_STT_MODEL_ID || "scribe_v1";
const SCRIBE_ENDPOINT = "https://api.elevenlabs.io/v1/speech-to-text";
const DEFAULT_LANGUAGE_CODE = process.env.ELEVENLABS_STT_LANGUAGE || "ko";
const SCRIBE_TIMEOUT_MS = 5 * 60 * 1000;
const TRANSCRIPT_CACHE_DIR = path.join(process.cwd(), "storage", "stt-cache");

// 자막 한 줄 기준. 세로 숏폼에서 Pretendard SemiBold 기준 18자를 넘으면 두 줄로 흘러 넘친다.
const MAX_CHARS = 18;
const MAX_DURATION_SEC = 2.8;
const MIN_DURATION_SEC = 0.6;
// 말이 이만큼 끊기면 문장이 바뀐 것으로 보고 자막을 나눈다.
const GAP_BREAK_SEC = 0.45;
// 다음 자막까지 이 정도 간격이면 붙여서 띄운다. 짧은 공백에 자막이 깜빡이는 걸 막는다.
const ABUT_GAP_SEC = 0.9;
const HOLD_SEC = 0.35;

const SENTENCE_END = /[.!?…]$/;
const CLAUSE_END = /[,、·]$/;

export type TranscriptWord = {
  text: string;
  start: number;
  end: number;
  type?: string;
};

export type TranscriptResult = {
  text: string;
  words: TranscriptWord[];
  languageCode?: string;
  languageProbability?: number;
  durationSec?: number;
};

export type CorrectionRule = {
  from: string;
  to: string;
};

type ScribeResponse = {
  language_code?: string;
  language_probability?: number;
  text?: string;
  audio_duration_secs?: number;
  words?: Array<{
    text?: string;
    start?: number;
    end?: number;
    type?: string;
  }>;
};

function guessMimeType(filePath: string) {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === ".wav") return "audio/wav";
  if (ext === ".m4a") return "audio/mp4";
  if (ext === ".flac") return "audio/flac";
  if (ext === ".ogg") return "audio/ogg";

  return "audio/mpeg";
}

function getTranscriptCachePath(audio: Buffer, languageCode: string) {
  const key = createHash("sha256")
    .update(audio)
    .update(`\0${SCRIBE_MODEL_ID}\0${languageCode}`)
    .digest("hex");

  return path.join(TRANSCRIPT_CACHE_DIR, `${key}.json`);
}

function readCachedTranscript(cachePath: string): TranscriptResult | undefined {
  try {
    if (!fs.existsSync(cachePath)) return undefined;

    const cached = JSON.parse(fs.readFileSync(cachePath, "utf-8")) as TranscriptResult;

    return Array.isArray(cached.words) && cached.words.length > 0 ? cached : undefined;
  } catch (error) {
    console.error("[STT] 캐시 읽기 실패:", error);
    return undefined;
  }
}

function writeCachedTranscript(cachePath: string, result: TranscriptResult) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(result), "utf-8");
  } catch (error) {
    // 캐시는 비용 절감용일 뿐이라 실패해도 자막 생성은 계속한다.
    console.error("[STT] 캐시 저장 실패:", error);
  }
}

/**
 * 오디오 파일을 ElevenLabs Scribe에 넘겨 단어 단위 타임스탬프를 받아온다.
 * TTS가 이미 입혀진 영상에서 자막을 되뽑을 때 쓴다.
 */
export async function transcribeAudio(
  audioPath: string,
  options: { languageCode?: string } = {},
): Promise<TranscriptResult> {
  if (!fs.existsSync(audioPath)) {
    throw new Error(`STT 오디오 파일이 없습니다: ${audioPath}`);
  }

  const buffer = fs.readFileSync(audioPath);
  const languageCode = options.languageCode ?? DEFAULT_LANGUAGE_CODE;
  const cachePath = getTranscriptCachePath(buffer, languageCode);
  const cached = readCachedTranscript(cachePath);

  // 교정표만 고쳐 다시 돌릴 때 같은 음성으로 API 비용을 또 쓰지 않는다.
  if (cached) return cached;

  if (!ELEVENLABS_API_KEY) {
    throw new Error(
      "ELEVENLABS_API_KEY가 없어 자동 자막을 만들 수 없습니다. .env.local을 확인해주세요.",
    );
  }

  const form = new FormData();

  form.append(
    "file",
    new Blob([new Uint8Array(buffer)], { type: guessMimeType(audioPath) }),
    path.basename(audioPath),
  );
  form.append("model_id", SCRIBE_MODEL_ID);
  form.append("timestamps_granularity", "word");

  if (languageCode) {
    form.append("language_code", languageCode);
  }

  const response = await fetch(SCRIBE_ENDPOINT, {
    method: "POST",
    headers: {
      "xi-api-key": ELEVENLABS_API_KEY,
    },
    body: form,
    signal: AbortSignal.timeout(SCRIBE_TIMEOUT_MS),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `ElevenLabs STT 실패 (${response.status}): ${detail.slice(0, 500)}`,
    );
  }

  const json = (await response.json()) as ScribeResponse;
  const words = (json.words ?? [])
    .filter(
      (word) =>
        typeof word.text === "string" &&
        typeof word.start === "number" &&
        typeof word.end === "number",
    )
    .map((word) => ({
      text: String(word.text),
      start: Number(word.start),
      end: Number(word.end),
      type: word.type,
    }));

  if (words.length === 0) {
    throw new Error(
      "음성에서 인식된 단어가 없습니다. 영상에 나레이션 음성이 들어있는지 확인해주세요.",
    );
  }

  const result: TranscriptResult = {
    text: json.text?.trim() ?? "",
    words,
    languageCode: json.language_code,
    languageProbability: json.language_probability,
    durationSec: json.audio_duration_secs,
  };

  writeCachedTranscript(cachePath, result);

  return result;
}

/**
 * "잘못 인식된 말 => 고칠 말" 형식을 한 줄에 하나씩 받는다.
 * STT는 숫자를 소리나는 대로 뱉기 때문에(810 -> "팔백육") 이 교정표가 품질을 좌우한다.
 */
export function parseCorrections(raw?: string): CorrectionRule[] {
  if (!raw?.trim()) return [];

  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("#"))
    .map((line) => {
      const separatorIndex = line.includes("=>")
        ? line.indexOf("=>")
        : line.indexOf("=");

      if (separatorIndex === -1) return null;

      const separatorLength = line.includes("=>") ? 2 : 1;
      const from = line.slice(0, separatorIndex).trim();
      const to = line.slice(separatorIndex + separatorLength).trim();

      if (!from) return null;

      // STT는 같은 소리도 실행마다 다르게 적는다("팔백육" vs "806").
      // 한 줄에서 "표기A|표기B => 고칠 말"로 여러 형태를 한꺼번에 받는다.
      return from
        .split("|")
        .map((variant) => variant.trim())
        .filter(Boolean)
        .map((variant) => ({ from: variant, to }));
    })
    .filter((rules): rules is CorrectionRule[] => rules !== null)
    .flat();
}

export function applyCorrections(text: string, rules: CorrectionRule[]) {
  return rules.reduce(
    (current, rule) => current.split(rule.from).join(rule.to),
    text,
  );
}

function wordsToText(words: TranscriptWord[]) {
  return words
    .map((word) => word.text.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 한 문장을 자막 줄 수만큼 균등하게 쪼갠다.
 * 앞줄을 최대 길이까지 채우고 남은 말을 흘리면 "몸 중심" / "편안해져요." 처럼
 * 어절이 어정쩡하게 갈리므로, 목표 길이에 가깝게 나누되 쉼표 자리를 우대한다.
 */
function splitSentenceEvenly(
  words: TranscriptWord[],
  maxChars: number,
  maxDuration: number,
): TranscriptWord[][] {
  const totalLength = wordsToText(words).length;

  if (totalLength <= maxChars && words[words.length - 1].end - words[0].start <= maxDuration) {
    return [words];
  }

  const chunkCount = Math.max(
    Math.ceil(totalLength / maxChars),
    Math.ceil((words[words.length - 1].end - words[0].start) / maxDuration),
  );

  if (chunkCount <= 1 || words.length <= 1) return [words];

  const targetLength = totalLength / chunkCount;
  const wordCount = words.length;

  // best[i] = i번째 단어부터 끝까지 나눴을 때의 최소 비용
  const best = new Array<number>(wordCount + 1).fill(Number.POSITIVE_INFINITY);
  const nextCut = new Array<number>(wordCount + 1).fill(-1);
  best[wordCount] = 0;

  for (let i = wordCount - 1; i >= 0; i -= 1) {
    for (let j = i + 1; j <= wordCount; j += 1) {
      const chunk = words.slice(i, j);
      const chunkLength = wordsToText(chunk).length;
      const chunkDuration = chunk[chunk.length - 1].end - chunk[0].start;

      if (best[j] === Number.POSITIVE_INFINITY) continue;

      let cost = (chunkLength - targetLength) ** 2;

      if (chunkLength > maxChars) cost += 1000 + (chunkLength - maxChars) ** 2;
      if (chunkDuration > maxDuration) cost += 500;

      // 쉼표에서 끊으면 읽기 좋으므로 약간 깎아준다.
      if (j < wordCount && CLAUSE_END.test(chunk[chunk.length - 1].text.trim())) {
        cost -= 12;
      }

      const total = cost + best[j];

      if (total < best[i]) {
        best[i] = total;
        nextCut[i] = j;
      }
    }
  }

  const chunks: TranscriptWord[][] = [];
  let cursor = 0;

  while (cursor < wordCount && nextCut[cursor] > cursor) {
    chunks.push(words.slice(cursor, nextCut[cursor]));
    cursor = nextCut[cursor];
  }

  return chunks.length > 0 ? chunks : [words];
}

/**
 * 단어 타임스탬프를 자막 한 줄 단위로 묶는다.
 * 먼저 문장 단위로 끊고, 긴 문장만 줄 수에 맞춰 균등하게 나눈다.
 */
export function buildSubtitleCues(
  words: TranscriptWord[],
  options: {
    maxChars?: number;
    maxDurationSec?: number;
    minDurationSec?: number;
    gapBreakSec?: number;
    videoDurationSec?: number;
  } = {},
): SubtitleItem[] {
  const maxChars = options.maxChars ?? MAX_CHARS;
  const maxDuration = options.maxDurationSec ?? MAX_DURATION_SEC;
  const minDuration = options.minDurationSec ?? MIN_DURATION_SEC;
  const gapBreak = options.gapBreakSec ?? GAP_BREAK_SEC;

  const spoken = words.filter(
    (word) => (word.type ?? "word") === "word" && word.text.trim(),
  );

  if (spoken.length === 0) return [];

  // 1단계: 문장부호와 말 끊김으로 문장을 나눈다.
  const sentences: TranscriptWord[][] = [];
  let current: TranscriptWord[] = [];

  for (const word of spoken) {
    if (current.length > 0) {
      const previous = current[current.length - 1];

      if (word.start - previous.end > gapBreak) {
        sentences.push(current);
        current = [];
      }
    }

    current.push(word);

    if (SENTENCE_END.test(word.text.trim())) {
      sentences.push(current);
      current = [];
    }
  }

  if (current.length > 0) sentences.push(current);

  // 2단계: 긴 문장만 균등 분할한다.
  const groups = sentences.flatMap((sentence) =>
    splitSentenceEvenly(sentence, maxChars, maxDuration),
  );

  const built = groups
    .map((group) => ({
      start: Number(group[0].start.toFixed(3)),
      end: Number(group[group.length - 1].end.toFixed(3)),
      text: wordsToText(group),
    }))
    .filter((cue) => cue.text && cue.end > cue.start);

  // 3단계: 화면에 스치듯 지나가는 조각은 앞 자막에 붙인다.
  const merged: SubtitleItem[] = [];

  for (const cue of built) {
    const previous = merged[merged.length - 1];

    if (
      previous &&
      cue.end - cue.start < minDuration &&
      `${previous.text} ${cue.text}`.length <= maxChars
    ) {
      previous.end = cue.end;
      previous.text = `${previous.text} ${cue.text}`;
      continue;
    }

    merged.push({ ...cue });
  }

  // 4단계: 자막이 깜빡이지 않도록 끝시간을 다음 자막까지 늘린다.
  return merged.map((cue, index) => {
    const next = merged[index + 1];
    let end = cue.end;

    if (next) {
      end = next.start - cue.end <= ABUT_GAP_SEC ? next.start : cue.end + HOLD_SEC;
    } else {
      end = cue.end + HOLD_SEC;

      if (options.videoDurationSec) {
        end = Math.min(end, options.videoDurationSec);
      }
    }

    return {
      start: cue.start,
      end: Number(Math.max(end, cue.end).toFixed(3)),
      text: cue.text,
    };
  });
}

function applyRuleToWords(words: TranscriptWord[], rule: CorrectionRule) {
  const texts = words.map((word) => word.text.trim());
  const joined = texts.join(" ");
  const offsets: number[] = [];
  let offset = 0;

  for (const text of texts) {
    offsets.push(offset);
    offset += text.length + 1;
  }

  const matches: number[] = [];
  let found = joined.indexOf(rule.from);

  while (found !== -1) {
    matches.push(found);
    found = joined.indexOf(rule.from, found + rule.from.length);
  }

  const result = words.map((word, index) => ({ ...word, text: texts[index] }));

  // 뒤에서부터 합쳐야 앞쪽 매치의 위치가 밀리지 않는다.
  for (const matchStart of matches.reverse()) {
    const matchEnd = matchStart + rule.from.length;
    let first = 0;

    while (offsets[first] + texts[first].length <= matchStart) first += 1;

    let last = first;

    while (last + 1 < offsets.length && offsets[last + 1] < matchEnd) last += 1;

    const prefix = result[first].text.slice(0, matchStart - offsets[first]);
    const suffix = result[last].text.slice(matchEnd - offsets[last]);

    result.splice(first, last - first + 1, {
      ...result[first],
      text: `${prefix}${rule.to}${suffix}`,
      end: result[last].end,
    });
  }

  return { words: result, appliedCount: matches.length };
}

/**
 * 자막 줄을 나누기 전에 단어 단위로 교정한다.
 * 줄을 나눈 뒤 고치면 두 줄에 걸친 표현을 놓치고, 교정 후 글자 수도 제한을 넘는다.
 */
export function applyCorrectionsToWords(
  words: TranscriptWord[],
  rules: CorrectionRule[],
) {
  let current = words.filter(
    (word) => (word.type ?? "word") === "word" && word.text.trim(),
  );
  let appliedCount = 0;

  for (const rule of rules) {
    const applied = applyRuleToWords(current, rule);

    current = applied.words;
    appliedCount += applied.appliedCount;
  }

  return { words: current, appliedCount };
}
