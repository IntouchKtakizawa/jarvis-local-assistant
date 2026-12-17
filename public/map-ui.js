const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
// Leaflet (about 160 KB) is loaded the first time a map is shown, not at startup.
let leaflet = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  leaflet ??= new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = new URL("./vendor/leaflet.css", import.meta.url).href; // also works under the GitHub Pages subpath
    const script = document.createElement("script");
    script.src = new URL("./vendor/leaflet.js", import.meta.url).href;
    script.onload = () => resolve();
    script.onerror = () => {
      leaflet = null;
      script.remove();
      reject(new Error("map library unavailable"));
    };
    document.head.append(css, script);
  });
  return leaflet;
}
export function renderMap(data, reply) {
  const card = el("section", "map-card"),
    header = el("div", "panel-heading"),
    copy = el("div");
  copy.append(
    el("div", "visual-eyebrow", "EXPLORE · INTERACTIVE MAP"),
    el("h3", "", data.title),
    el("p", "", data.description),
  );
  const external = el("a", "panel-link", "Open map ↗");
  external.href = data.source;
  external.target = "_blank";
  external.rel = "noopener noreferrer";
  header.append(copy, external);
  const surface = el("div", "map-surface");
  surface.setAttribute("aria-label", `Interactive map of ${data.title}`);
  const foot = el("div", "map-foot");
  foot.append(el("span", "", "Drag to explore · + / − to zoom"));
  const reset = el("button", "panel-link", "Reset view");
  reset.type = "button";
  foot.append(reset);
  card.append(header, surface, foot);
  reply.el.insertBefore(card, reply.content);
  surface.textContent = "Loading map…";
  loadLeaflet().then(
    () => card.isConnected && draw(),
    () => {
      surface.textContent = "The map library did not load. Use Open map to view this place.";
    },
  );
  function draw() {
    surface.textContent = "";
    const map = L.map(surface, { scrollWheelZoom: false });
    const [south, north, west, east] = data.bounds;
    const fit = () =>
      map.fitBounds(
        [
          [south, west],
          [north, east],
        ],
        { padding: [22, 22], maxZoom: 14 },
      );
    fit();
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      referrerPolicy: "strict-origin-when-cross-origin",
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>',
    });
    let loaded = 0;
    tiles.on("tileload", () => {
      loaded++;
      surface.dataset.loaded = String(loaded);
    });
    tiles.on("tileerror", () => {
      if (!loaded) {
        foot.firstChild.textContent =
          "Map tiles are unavailable. Use Open map to view this place.";
      }
    });
    tiles.addTo(map);
    const marker = L.circleMarker([data.lat, data.lon], {
      radius: 7,
      color: "#fff",
      weight: 2,
      fillColor: "#168ebd",
      fillOpacity: 1,
    }).addTo(map);
    const label = el("strong", "", data.title);
    marker.bindPopup(label);
    reset.addEventListener("click", fit);
    let removed = false;
    const resize = () => !removed && map.invalidateSize();
    const observer = new ResizeObserver(resize);
    observer.observe(surface);
    card.addEventListener(
      "jarvis-dispose",
      () => {
        removed = true;
        observer.disconnect();
        map.stop();
        map.remove();
      },
      { once: true },
    );
    setTimeout(resize, 50);
  }
}
