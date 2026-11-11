/**
 * 여러 매장 영상을 한꺼번에 넣었을 때 매장별로 자동으로 묶는다. (브라우저·테스트 공용 순수 로직)
 *
 * 1) 촬영 위치가 대부분 있으면: 300m 안에서 찍은 영상끼리 같은 매장
 * 2) 촬영 시각만 있으면: 시간순으로 놓고 60분 넘게 비는 곳에서 나눔
 * 3) 둘 다 없으면: 자동으로 묶지 않음 (화면에서 직접 고르기)
 * 정보가 없는 영상은 "미분류"로 남겨 사람이 고르게 한다.
 */

export type GroupItem = {
  key: string;
  time?: number;
  lat?: number;
  lon?: number;
};

export type GroupResult = {
  method: "location" | "time" | "none";
  groups: string[][];
  unassigned: string[];
};

export const SAME_PLACE_METERS = 300;
export const NEW_VISIT_GAP_MS = 60 * 60 * 1000;

export function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const hasLocation = (item: GroupItem): item is GroupItem & { lat: number; lon: number } =>
  Number.isFinite(item.lat) && Number.isFinite(item.lon);
const hasTime = (item: GroupItem): item is GroupItem & { time: number } => Number.isFinite(item.time);

function byTime(a: GroupItem, b: GroupItem) {
  return (a.time ?? Infinity) - (b.time ?? Infinity);
}

export function groupItems(items: GroupItem[]): GroupResult {
  if (items.length === 0) return { method: "none", groups: [], unassigned: [] };

  const located = items.filter(hasLocation);
  const timed = items.filter(hasTime);

  if (located.length >= Math.max(1, Math.ceil(items.length * 0.6))) {
    const clusters: Array<{ lat: number; lon: number; members: GroupItem[] }> = [];
    for (const item of [...located].sort(byTime)) {
      const near = clusters.find((cluster) => distanceMeters(cluster, item) <= SAME_PLACE_METERS);
      if (near) {
        near.members.push(item);
        const n = near.members.length;
        near.lat += (item.lat - near.lat) / n;
        near.lon += (item.lon - near.lon) / n;
      } else {
        clusters.push({ lat: item.lat, lon: item.lon, members: [item] });
      }
    }

    // 위치는 없지만 시간이 있는 영상은 시간이 가장 가까운(60분 이내) 묶음에 붙인다.
    const unassigned: string[] = [];
    for (const item of items.filter((entry) => !hasLocation(entry))) {
      if (!hasTime(item)) {
        unassigned.push(item.key);
        continue;
      }
      let best: { cluster: (typeof clusters)[number]; gap: number } | undefined;
      for (const cluster of clusters) {
        for (const member of cluster.members) {
          if (!hasTime(member)) continue;
          const gap = Math.abs(member.time - item.time);
          if (gap <= NEW_VISIT_GAP_MS && (!best || gap < best.gap)) best = { cluster, gap };
        }
      }
      if (best) best.cluster.members.push(item);
      else unassigned.push(item.key);
    }

    return {
      method: "location",
      groups: clusters.map((cluster) => [...cluster.members].sort(byTime).map((member) => member.key)),
      unassigned,
    };
  }

  if (timed.length >= Math.max(1, Math.ceil(items.length * 0.6))) {
    const sorted = [...timed].sort(byTime);
    const groups: string[][] = [];
    let current: string[] = [];
    let last: number | undefined;
    for (const item of sorted) {
      if (last !== undefined && item.time - last > NEW_VISIT_GAP_MS) {
        groups.push(current);
        current = [];
      }
      current.push(item.key);
      last = item.time;
    }
    if (current.length) groups.push(current);
    return {
      method: "time",
      groups,
      unassigned: items.filter((item) => !hasTime(item)).map((item) => item.key),
    };
  }

  return { method: "none", groups: [], unassigned: items.map((item) => item.key) };
}

/** ISO 6709 위치 문자열(+37.5665+126.9780+012.3/)을 위도·경도로. 영상 메타데이터의 촬영 위치 형식. */
export function parseIso6709(text: string) {
  const match = text.match(/([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/?/);
  if (!match) return undefined;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  if (lat === 0 && lon === 0) return undefined;
  return { lat, lon };
}
