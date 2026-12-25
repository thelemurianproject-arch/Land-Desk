// Map page drawing. Loaded on demand by app.js, so callers never download it.
import L from "leaflet";

// Draws an ArcGIS map service (parcel lines, flood zones) as map tiles.
const ArcLayer = L.TileLayer.extend({
  getTileUrl(c) {
    const b = this._tileCoordsToBounds(c), crs = this._map.options.crs;
    const sw = crs.project(b.getSouthWest()), ne = crs.project(b.getNorthEast());
    return `${this.options.service}/export?bbox=${sw.x},${sw.y},${ne.x},${ne.y}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&f=image&layers=show:${this.options.layer}`;
  },
});
function loadLeafletCss() { if (document.querySelector('link[href="/leaflet.css"]')) return; const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/leaflet.css"; document.head.append(l); }
export function drawMap(box, f, shape) {
  loadLeafletCss();
  const map = L.map(box, { zoomControl: true, attributionControl: true });
  const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery © Esri" }).addTo(map);
  const streets = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "© Esri" });
  const overlays = {};
  if (String(f.State || "").toUpperCase() === "NC") overlays["Parcel lines"] = new ArcLayer("", { service: "https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer", layer: 1, minZoom: 14, maxZoom: 19, opacity: 0.9, attribution: "Parcels: NC OneMap" }).addTo(map);
  overlays["Flood zones"] = new ArcLayer("", { service: "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer", layer: 28, maxZoom: 19, opacity: 0.45, attribution: "Flood: FEMA" }).addTo(map);
  if (shape?.rings?.length) {
    const poly = L.polygon(shape.rings.map((r) => r.map(([x, y]) => [y, x])), { color: "#ffd84d", weight: 3, fillOpacity: 0.08 }).addTo(map);
    overlays["This parcel"] = poly;
    map.fitBounds(poly.getBounds(), { padding: [20, 20] });
  } else map.setView([f.Latitude, f.Longitude], 16);
  L.control.layers({ Satellite: sat, Streets: streets }, overlays, { collapsed: true }).addTo(map);
  setTimeout(() => map.invalidateSize(), 50);
}
