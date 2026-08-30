/**
 * YouVibe Backend – Cloudflare Worker (kostenloser Plan reicht)
 *
 * Endpunkte:
 *   GET /health
 *   GET /resolve?url=<link>&mode=audio|video   -> { title, artist, cover, type, mediaUrl, duration }
 *   GET /proxy?url=<mediaUrl>                  -> streamt die Datei (CORS + Range)
 *
 * Deploy:
 *   1. dash.cloudflare.com -> Workers & Pages -> Create -> Worker
 *   2. Diesen Code einfügen, deployen
 *   3. Worker-URL in der App unter "Backend-URL" eintragen
 *
 * Hinweis: nur für private Nutzung. Es wird nichts gespeichert.
 */

// Cobalt-kompatible Instanz (Open Source). Bei Bedarf austauschen oder
// als Worker-Variable COBALT_API überschreiben.
const DEFAULT_COBALT = [
  "https://co.otomir23.me",
  "https://dwnld.nichind.dev",
  "https://cobalt-backend.canine.tools",
].join(",");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,HEAD,OPTIONS",
  "Access-Control-Allow-Headers": "Range,Content-Type",
  "Access-Control-Expose-Headers": "Content-Length,Content-Range,Accept-Ranges,Content-Type",
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS },
  });

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    const url = new URL(request.url);
    const cobalt = (env && env.COBALT_API) || DEFAULT_COBALT;

    if (url.pathname === "/health" || url.pathname === "/") {
      return json({ ok: true, service: "youvibe-backend", cobalt });
    }

    if (url.pathname === "/resolve") {
      const target = url.searchParams.get("url");
      const mode = url.searchParams.get("mode") === "video" ? "video" : "audio";
      if (!isValidHttpUrl(target)) return json({ error: "Ungültiger Link." }, 400);
      try {
        const [meta, media] = await Promise.all([
          fetchMetadata(target),
          fetchMediaUrl(cobalt, target, mode),
        ]);
        if (!media.mediaUrl && !meta.title) {
          return json({ error: "Link konnte nicht verarbeitet werden." }, 502);
        }
        return json({
          title: meta.title || "Unbenannter Stream",
          artist: meta.artist || hostOf(target),
          cover: meta.cover || "",
          duration: meta.duration || 0,
          type: mode === "video" ? "video" : "audio",
          mediaUrl: media.mediaUrl || "",
          note: media.note || "",
        });
      } catch (e) {
        return json({ error: String((e && e.message) || e) }, 502);
      }
    }

    if (url.pathname === "/proxy") {
      const target = url.searchParams.get("url");
      if (!isValidHttpUrl(target)) return json({ error: "Ungültiger Medienlink." }, 400);

      const headers = new Headers();
      const range = request.headers.get("Range");
      if (range) headers.set("Range", range);
      headers.set("User-Agent", "Mozilla/5.0 (compatible; YouVibe/1.0)");
      headers.set("Accept", "*/*");

      const upstream = await fetch(target, { headers, redirect: "follow" });
      const out = new Headers(CORS);
      for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
        const v = upstream.headers.get(h);
        if (v) out.set(h, v);
      }
      if (!out.has("accept-ranges")) out.set("accept-ranges", "bytes");
      out.set("Cache-Control", "no-store");
      return new Response(upstream.body, { status: upstream.status, headers: out });
    }

    return json({ error: "Not found" }, 404);
  },
};

/* ---------------- helpers ---------------- */

function isValidHttpUrl(value) {
  if (!value) return false;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function hostOf(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return "Web Stream";
  }
}

function oembedEndpoint(target) {
  const h = hostOf(target);
  if (h.includes("youtube.com") || h.includes("youtu.be"))
    return "https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(target);
  if (h.includes("soundcloud.com"))
    return "https://soundcloud.com/oembed?format=json&url=" + encodeURIComponent(target);
  if (h.includes("tiktok.com"))
    return "https://www.tiktok.com/oembed?url=" + encodeURIComponent(target);
  if (h.includes("vimeo.com"))
    return "https://vimeo.com/api/oembed.json?url=" + encodeURIComponent(target);
  if (h.includes("dailymotion.com"))
    return "https://www.dailymotion.com/services/oembed?format=json&url=" + encodeURIComponent(target);
  if (h.includes("bandcamp.com"))
    return "https://bandcamp.com/api/mobile/24/oembed?url=" + encodeURIComponent(target);
  return null;
}

async function fetchMetadata(target) {
  const endpoint = oembedEndpoint(target);
  if (endpoint) {
    try {
      const r = await fetch(endpoint, { headers: { "User-Agent": "Mozilla/5.0 (compatible; YouVibe/1.0)" } });
      if (r.ok) {
        const d = await r.json();
        return {
          title: d.title || "",
          artist: d.author_name || "",
          cover: (d.thumbnail_url || "").replace("hqdefault", "maxresdefault"),
          duration: d.duration || 0,
        };
      }
    } catch {
      /* fällt auf OG-Tags zurück */
    }
  }
  return await fetchOpenGraph(target);
}

async function fetchOpenGraph(target) {
  try {
    const r = await fetch(target, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; YouVibe/1.0)", Accept: "text/html" },
    });
    if (!r.ok) return {};
    const html = (await r.text()).slice(0, 250000);
    const pick = (prop) => {
      const re = new RegExp(
        '<meta[^>]+(?:property|name)=["\']' + prop + '["\'][^>]*content=["\']([^"\']+)["\']',
        "i"
      );
      const m = html.match(re);
      return m ? decodeEntities(m[1]) : "";
    };
    const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    return {
      title: pick("og:title") || (titleTag ? decodeEntities(titleTag[1]).trim() : ""),
      artist: pick("og:site_name") || hostOf(target),
      cover: pick("og:image"),
      duration: 0,
    };
  } catch {
    return {};
  }
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

async function fetchMediaUrl(cobaltConfig, target, mode) {
  const instances = String(cobaltConfig)
    .split(",")
    .map((x) => x.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  const body = {
    url: target,
    downloadMode: mode === "audio" ? "audio" : "auto",
    audioFormat: "mp3",
    videoQuality: "720",
    filenameStyle: "basic",
  };

  let lastNote = "kein Medienlink erhalten";
  for (const base of instances) {
    try {
      const r = await fetch(base + "/", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (d && (d.status === "tunnel" || d.status === "redirect" || d.status === "stream") && d.url) {
        return { mediaUrl: d.url, filename: d.filename || "" };
      }
      if (d && d.status === "picker" && Array.isArray(d.picker) && d.picker.length) {
        return { mediaUrl: d.picker[0].url, filename: d.filename || "" };
      }
      if (d && d.url) return { mediaUrl: d.url, filename: d.filename || "" };
      lastNote =
        (d && d.error && (d.error.code || d.error)) || (d && d.text) || "kein Medienlink erhalten";
    } catch (e) {
      lastNote = "Extraktions-API nicht erreichbar";
    }
  }
  return { mediaUrl: "", note: String(lastNote) };
}
