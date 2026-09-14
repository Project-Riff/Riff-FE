// 썸네일 제목에 사용할 수 있는 폰트 목록. 파일은 public/fonts 아래에 둔다.
// (클라이언트 미리보기와 서버 ffmpeg 렌더링이 같은 목록을 공유한다)
export const THUMBNAIL_FONTS = [
  { id: "pretendard-semibold", label: "프리텐다드 (기본)", file: "Pretendard-SemiBold.otf" },
  { id: "pretendard-regular", label: "프리텐다드 얇게", file: "Pretendard-Regular.otf" },
  { id: "black-han-sans", label: "검은고딕", file: "BlackHanSans-Regular.ttf" },
  { id: "do-hyeon", label: "도현", file: "DoHyeon-Regular.ttf" },
  { id: "jua", label: "주아", file: "Jua-Regular.ttf" },
  { id: "gugi", label: "구기", file: "Gugi-Regular.ttf" },
  { id: "wanted-sans-extrabold", label: "원티드 산스 굵게", file: "WantedSans-ExtraBold.otf" },
  { id: "wanted-sans-black", label: "원티드 산스 아주 굵게", file: "WantedSans-Black.otf" },
  { id: "gangwon-edu-teunteun", label: "강원교육튼튼", file: "GangwonEduTeunteun.ttf" },
] as const;

export type ThumbnailFontId = (typeof THUMBNAIL_FONTS)[number]["id"];

export const DEFAULT_THUMBNAIL_FONT_ID: ThumbnailFontId = "pretendard-semibold";

export function getThumbnailFont(id?: string) {
  return (
    THUMBNAIL_FONTS.find((font) => font.id === id) ??
    THUMBNAIL_FONTS.find((font) => font.id === DEFAULT_THUMBNAIL_FONT_ID)!
  );
}
