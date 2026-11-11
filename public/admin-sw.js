/*
 * Ryff 모바일 업로드용 서비스워커 (scope: /admin/)
 *
 * 안드로이드에서 갤러리 > 공유 > "Ryff 업로드"를 누르면 브라우저가 영상을
 * /admin/m/share 로 POST 한다. 여기서 그 요청을 가로채 영상을 캐시에 잠깐 넣어두고
 * /admin/m?shared=1 로 보내면, 업로드 화면이 캐시에서 영상을 꺼내 채운다.
 * (iOS 사파리는 공유 대상 등록을 지원하지 않아 화면에서 직접 고르면 된다)
 */

const SHARE_CACHE = "ryff-share";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (event.request.method === "POST" && url.pathname === "/admin/m/share") {
    event.respondWith(
      (async () => {
        try {
          const form = await event.request.formData();
          const files = form.getAll("videos").filter((item) => item instanceof File);
          const cache = await caches.open(SHARE_CACHE);

          for (const key of await cache.keys()) await cache.delete(key);

          await Promise.all(
            files.map((file, index) =>
              cache.put(
                `/__shared/${index}`,
                new Response(file, {
                  headers: {
                    "Content-Type": file.type || "video/mp4",
                    "X-File-Name": encodeURIComponent(file.name || `shared_${index + 1}.mp4`),
                  },
                }),
              ),
            ),
          );

          const text = [form.get("title"), form.get("text")].filter(Boolean).join("\n");
          if (text) {
            await cache.put("/__shared/text", new Response(String(text)));
          }
        } catch (error) {
          console.error("[admin-sw] share 처리 실패", error);
        }

        return Response.redirect("/admin/m?shared=1", 303);
      })(),
    );
  }
});
