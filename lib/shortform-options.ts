// 숏폼 스튜디오 선택 옵션. 클라이언트(선택 UI·미리보기)와 서버(프롬프트·제목 생성)가 함께 사용한다.

export const CONTENT_TYPES = [
  {
    id: "restaurant",
    label: "음식점·카페",
    placeholder: "메뉴, 분위기, 강점",
    hint: "",
  },
  {
    id: "store",
    label: "매장·서비스",
    placeholder: "서비스, 공간, 강점",
    hint: "미용실·헬스장·숙소·공방·병원·학원 같은 오프라인 매장이나 서비스 홍보 영상입니다. 공간, 서비스가 진행되는 과정, 결과물, 고객의 반응이 핵심입니다.",
  },
  {
    id: "event",
    label: "스포츠·행사·공연",
    placeholder: "행사명, 하이라이트, 결과",
    hint: "스포츠 경기·대회·행사·공연 하이라이트 영상입니다. 결정적인 순간, 현장의 열기와 분위기, 사람들의 반응, 결과(승리·수상·피날레)가 핵심입니다.",
  },
  {
    id: "product",
    label: "제품 소개",
    placeholder: "제품명, 기능, 장점",
    hint: "제품 소개·리뷰 영상입니다. 제품 전체 모습, 실제 사용 장면, 디테일, 사용 전후 변화나 결과가 핵심입니다.",
  },
  {
    id: "vlog",
    label: "일상·여행·브이로그",
    placeholder: "장소, 활동, 분위기",
    hint: "일상·여행·브이로그 영상입니다. 인물의 표정과 감정, 장소와 풍경, 활동하는 순간의 분위기가 핵심입니다.",
  },
  {
    id: "general",
    label: "기타 (영상 보고 판단)",
    placeholder: "영상에서 강조할 점",
    hint: "특정 업종에 한정되지 않은 영상입니다. 영상을 직접 보고 무엇을 홍보·소개하는 영상인지 판단한 뒤, 그 주제에 가장 설득력 있는 장면을 고르세요.",
  },
] as const;

export type ContentTypeId = (typeof CONTENT_TYPES)[number]["id"];

export const DEFAULT_CONTENT_TYPE_ID: ContentTypeId = "restaurant";

export function getContentType(id?: string) {
  return (
    CONTENT_TYPES.find((type) => type.id === id) ??
    CONTENT_TYPES.find((type) => type.id === DEFAULT_CONTENT_TYPE_ID)!
  );
}

export function isRestaurantContent(id?: string) {
  return getContentType(id).id === "restaurant";
}

export const ADDRESS_DISPLAY_OPTIONS = [
  { id: "province", label: "시·도만 (예: 서울)" },
  { id: "dong", label: "동까지 (예: 노원구 상계동)" },
  { id: "none", label: "주소 사용 안 함" },
] as const;

export type AddressDisplayId = (typeof ADDRESS_DISPLAY_OPTIONS)[number]["id"];

export const DEFAULT_ADDRESS_DISPLAY_ID: AddressDisplayId = "province";

export function getAddressDisplay(id?: string): AddressDisplayId {
  return (
    ADDRESS_DISPLAY_OPTIONS.find((option) => option.id === id)?.id ??
    DEFAULT_ADDRESS_DISPLAY_ID
  );
}

export const SOURCE_AUDIO_OPTIONS = [
  { id: "on", label: "원본 소리 넣기" },
  { id: "off", label: "원본 소리 없애기" },
] as const;

export const SFX_OPTIONS = [
  { id: "on", label: "효과음 넣기" },
  { id: "off", label: "효과음 없애기" },
] as const;

export type ToggleId = "on" | "off";

export function getToggle(id?: string): ToggleId {
  return id === "off" ? "off" : "on";
}

const PROVINCE_PATTERNS: Array<[RegExp, string]> = [
  [/^서울(?:특별시|시)?/, "서울"],
  [/^부산(?:광역시|시)?/, "부산"],
  [/^대구(?:광역시|시)?/, "대구"],
  [/^인천(?:광역시|시)?/, "인천"],
  [/^광주(?:광역시|시)?/, "광주"],
  [/^대전(?:광역시|시)?/, "대전"],
  [/^울산(?:광역시|시)?/, "울산"],
  [/^세종(?:특별자치시|시)?/, "세종"],
  [/^제주(?:특별자치도|도)?/, "제주"],
  [/^경기(?:도)?/, "경기"],
  [/^강원(?:특별자치도|도)?/, "강원"],
  [/^충북|^충청북도/, "충북"],
  [/^충남|^충청남도/, "충남"],
  [/^전북|^전라북도|^전북특별자치도/, "전북"],
  [/^전남|^전라남도/, "전남"],
  [/^경북|^경상북도/, "경북"],
  [/^경남|^경상남도/, "경남"],
];

function getProvince(address: string) {
  for (const [pattern, value] of PROVINCE_PATTERNS) {
    if (pattern.test(address)) {
      return value;
    }
  }

  return address.split(/\s+/)[0] ?? "";
}

// "서울 노원구 상계동 123" → "노원구 상계동"
// "서울 노원구 동일로 1234 (상계동)" → "노원구 상계동"
// "서울 성수동" → "서울 성수동" (구가 없으면 시·도를 앞에 붙임)
function getDistrictAndDong(address: string) {
  const tokens = address
    .replace(/[(),]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  const district =
    [...tokens].reverse().find((token) => /^[가-힣]+(구|군)$/.test(token)) ??
    tokens.slice(1).find((token) => /^[가-힣]+시$/.test(token)) ??
    "";

  const dong =
    tokens.find(
      (token) =>
        token !== district && /^[가-힣][가-힣0-9]*(동|읍|면|가)$/.test(token),
    ) ?? "";

  if (district && dong) return `${district} ${dong}`;
  if (dong) return `${getProvince(address)} ${dong}`;
  return district;
}

// 주소 사용 안 함이면 프롬프트·캡션 등 콘텐츠 생성에 주소를 넘기지 않는다.
export function getContentAddress(info?: { address?: string; addressDisplay?: string }) {
  return getAddressDisplay(info?.addressDisplay) === "none"
    ? ""
    : info?.address?.trim() || "";
}

export function formatAddressTitle(address: string | undefined, display?: string) {
  const normalized = address?.trim() ?? "";
  const mode = getAddressDisplay(display);

  if (!normalized || mode === "none") {
    return "";
  }

  if (mode === "dong") {
    return getDistrictAndDong(normalized) || getProvince(normalized);
  }

  return getProvince(normalized);
}

/** 영상 완성 후 인스타 처리 방식 */
export const PUBLISH_MODE_OPTIONS = [
  { id: "manual", label: "확인 후 직접 게시" },
  { id: "now", label: "완성되면 바로 게시" },
  { id: "slot", label: "다음 게시 시간대에 예약" },
  { id: "review", label: "고객 확인 링크 → 승인되면 예약" },
] as const;
