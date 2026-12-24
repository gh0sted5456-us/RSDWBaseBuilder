// Offline World Map dataset served dynamically by the desktop studio server
// (includes official Ashenfall + Dowdun Underground maps plus auto-discovered modded regions).
export const LOCAL_WORLD = Object.freeze({
  version: "dynamic",
  dynamicVersion: true,
  sectionId: "bramblemead-valley",
  root: new URL("/api/world-map/", typeof location !== "undefined" ? location.origin : "http://127.0.0.1/"),
  models: new URL("/upstream/models/", typeof location !== "undefined" ? location.origin : "http://127.0.0.1/"),
});
